package webchat

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/qiuyier/omni-agent-customer-service/internal/conversation"
	"github.com/qiuyier/omni-agent-customer-service/internal/customerservice"
)

const MessageReceiptPath = "/chat/v1/message-receipt"

// POST carries the original event/content without placing user content in URLs.
// This is strictly a read: no receive, generation, status change or replay.
func (g *Gateway) receipt(w http.ResponseWriter, r *http.Request, claims identity) {
	var request struct {
		EventID string `json:"event_id"`
		Content string `json:"content"`
	}
	if !decode(w, r, &request, "event_id", "content") {
		return
	}
	if !validID(request.EventID) || strings.TrimSpace(request.Content) == "" || !utf8.ValidString(request.Content) || len(request.Content) > MaxContentBytes {
		problem(w, 400, "invalid_request")
		return
	}
	result := struct {
		ConversationID string `json:"conversation_id"`
		EventID        string `json:"event_id"`
		ReadAllowed    bool   `json:"read_allowed"`
		Accepted       bool   `json:"accepted"`
		ReplyStatus    string `json:"reply_status,omitempty"`
		RetryAllowed   bool   `json:"retry_allowed"`
		MessageID      string `json:"message_id,omitempty"`
	}{ConversationID: claims.conversation, EventID: request.EventID}
	err := g.repo.WithinTx(r.Context(), func(tx conversation.Transaction) error {
		current, err := tx.FindConversation(claims.conversation)
		if errors.Is(err, conversation.ErrConversationNotFound) {
			result.ReadAllowed = true
			return nil
		}
		if err != nil {
			return err
		}
		if err = ownership(current, claims); err != nil {
			return err
		}
		message, err := tx.FindMessageByExternalID(claims.channel, mapped("event", claims.conversation, request.EventID))
		if errors.Is(err, conversation.ErrMessageNotFound) {
			result.ReadAllowed = current.Status() == conversation.StatusBotActive
			return nil
		}
		if err != nil {
			return err
		}
		if message.ConversationID() != claims.conversation || message.Sender() != conversation.SenderCustomer || message.SenderID() != claims.customer {
			return customerservice.ErrConversationMismatch
		}
		if message.Content() != request.Content {
			return customerservice.ErrIdempotencyConflict
		}
		result.Accepted = true
		result.MessageID = message.ID()
		_, replyErr := tx.FindReplyByTriggerMessageID(message.ID())
		if replyErr == nil {
			result.ReplyStatus = "replied"
			return nil
		}
		if !errors.Is(replyErr, conversation.ErrReplyNotFound) {
			return replyErr
		}
		result.ReplyStatus = "unavailable"
		if current.Status() != conversation.StatusBotActive {
			return nil
		}
		messages, listErr := tx.ListMessages(claims.conversation)
		if listErr != nil {
			return listErr
		}
		latest := ""
		for _, candidate := range messages {
			if candidate.Sender() == conversation.SenderCustomer {
				latest = candidate.ID()
			}
		}
		if latest == message.ID() {
			result.ReplyStatus = "not_replied"
			result.ReadAllowed = true
			result.RetryAllowed = true
		}
		return nil
	})
	if err != nil {
		applicationError(w, err)
		return
	}
	writeJSON(w, 200, result)
}
