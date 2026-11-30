import '@testing-library/jest-dom/vitest';

// jsdom 未实现 scrollIntoView，练习页里暂时用不到，留桩避免潜在报错
Element.prototype.scrollIntoView = function scrollIntoView() {};
