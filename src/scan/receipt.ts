// 回执生成：纯本地、同步、无网络往返。慢网拉复盘数据时回执延迟不受链路影响。
export interface Receipt {
  boxId: string;
  shiftId: string;
  seq: number;
  chute: string;
  accepted: boolean;
  reason?: string;
  at: number;
}

// 箱号规则：2 位字母 + 6~12 位数字，例如 BX100234
const BOX_RE = /^[A-Z]{2}\d{6,12}$/;

export function makeReceipt(raw: string, shiftId: string, seq: number): Receipt {
  const boxId = raw.trim().toUpperCase();
  const accepted = BOX_RE.test(boxId);
  let h = 0;
  for (let i = 0; i < boxId.length; i++) h = (h * 31 + boxId.charCodeAt(i)) >>> 0;
  const chute = 'C' + String((h % 24) + 1).padStart(2, '0');
  return {
    boxId,
    shiftId,
    seq,
    chute,
    accepted,
    reason: accepted ? undefined : '箱号格式应为 2 位字母 + 6~12 位数字',
    at: Date.now(),
  };
}
