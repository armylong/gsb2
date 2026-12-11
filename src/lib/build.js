export const BUILD_VARIANT =
  typeof globalThis.__BUILD_VARIANT__ === 'string' ? globalThis.__BUILD_VARIANT__ : 'lean';

export const IS_CONTROL = BUILD_VARIANT === 'control';
