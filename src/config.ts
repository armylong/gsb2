/** 全局固定常量：默认并排的两份档案与书页设计尺寸。
 *  与 scripts/make-fixtures.mjs 生成的 index.json defaults 保持一致。 */

export const DEFAULT_LEFT_ARCHIVE = 'manual-cnc-milling';
export const DEFAULT_RIGHT_ARCHIVE = 'manual-spectrum-analyzer';

/** 书页设计尺寸（CSS px），所有缩放都相对它计算 */
export const SHEET_WIDTH = 820;
export const SHEET_HEIGHT = 1160;

/** 缩放范围（相对设计尺寸） */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
export const ZOOM_STEP = 1.2;

/** 高精度表下载：首次 + 最多 3 次重试 */
export const TABLE_MAX_ATTEMPTS = 4;

/** 测试/调试钩子版本 */
export const DEBUG_API_VERSION = '1.0.0';
