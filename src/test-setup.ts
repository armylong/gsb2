import '@testing-library/jest-dom/vitest';

// jsdom 没有实现 BroadcastChannel；存活探测在测试里由 liveness.test 注入假实现，
// 组件测试则走“不支持”的降级路径。

