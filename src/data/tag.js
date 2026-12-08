// 同一张价签的数字不随语言变化；语言只改变货币符号、小数位和文案。
// 「切换币种」只做展示：金额不换算，仅按目标语言的货币和小数位格式化。
export const TAG = {
  skuKey: 'value.sku',
  productKey: 'value.product',
  stock: { count: 1, unitKey: 'stock.count' },
  minOrder: { count: 12, unitKey: 'minOrder.count' },
  unitPricePerSheet: 0.468,
  effectiveDate: '2026-12-01T00:00:00',
  provenanceKey: 'value.provenance',
};
