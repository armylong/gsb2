import './styles.css';
import { installPerfProbe } from './perf/probe';
import { initPreview } from './preview';
import { DEFAULT_CROP, SOURCE_HEIGHT, SOURCE_WIDTH, getInitialEngine } from './config';
import type { WaxAppState } from './types';

// 性能探针随入口包静态安装（体积极小，只做观察，不影响业务）。
installPerfProbe();

// 全局可观测状态：基准脚本通过 window.__WAX_STATE__ 等待任务/读取进度与下载记录。
const state: WaxAppState = {
  engine: getInitialEngine(),
  image: {
    src: `${import.meta.env.BASE_URL}test-rubbing.png`,
    width: SOURCE_WIDTH,
    height: SOURCE_HEIGHT,
    complete: false,
  },
  crop: { ...DEFAULT_CROP },
  dialogOpen: false,
  job: null,
  downloads: [],
};
window.__WAX_STATE__ = state;

initPreview();
