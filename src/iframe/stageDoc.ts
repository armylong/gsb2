import frameHtml from './stage-frame.html?raw'

/** 生成某个舞台专用的 srcdoc（每个舞台一个独立 iframe 文档，rem 基准互不干扰） */
export function buildStageDoc(stageId: string): string {
  return frameHtml.replaceAll('__STAGE_ID__', stageId)
}
