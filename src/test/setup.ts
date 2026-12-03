import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// 每个用例后卸载组件，避免多次 render 残留在同一 document 上互相干扰
afterEach(() => cleanup());
