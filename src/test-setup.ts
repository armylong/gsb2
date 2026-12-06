// 告诉 React 当前处于测试环境, 使 act(...) 生效且不再告警
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
