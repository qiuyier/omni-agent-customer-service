const S='order.shipping',F='order.refund',D='order.delivery',R='repair.progress';
export const pairs=[
  ['refund-repair','订单号 E808 的钱退回来了没，另外我拿去检修的 R-809 能取了吗？',F+'|'+R,'answer',F,'E808',R,'R-809'],
  ['repair-shipping','我送去检修的 R-404 可以领了没？还有订单号 A101 仓库把货交给承运方了吗？',R+'|'+S,'answer',R,'R-404',S,'A101'],
  ['delivery-refund','订单号 C303 东西到派送环节了吗？订单号 B202 钱退回来了没？',D+'|'+F,'answer',D,'C303',F,'B202'],
  ['hybrid','订单号 A101 发货了吗？订单号 B202 退回的款项到哪一步了？',S+'|'+F,'answer',S,'A101',F,'B202'],
  ['direct-pair','订单号 A101 发货了吗？订单号 B202 退款进度？',null,'answer',S,'A101',F,'B202'],
  ['write-pair','订单号 A101 发货了吗？取消订单号 B202',null,'clarify'],
  ['foreign-pair','订单号 A101 发货了吗？同事的 R-404 能领了吗？',null,'clarify']
];
