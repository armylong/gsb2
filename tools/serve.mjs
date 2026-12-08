import { createStaticServer, repoRoot } from './server.mjs';

const { port } = await createStaticServer(repoRoot);
console.log(`静态服务已启动：`);
console.log(`  甲版（首屏全量加载）  http://127.0.0.1:${port}/src/v1/`);
console.log(`  乙版（按需加载）      http://127.0.0.1:${port}/src/v2/`);
