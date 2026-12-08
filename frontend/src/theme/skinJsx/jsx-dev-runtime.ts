/** React's development JSX runtime with inline colours in the skin (see jsx-runtime.ts). */
import type { ElementType, Key, ReactElement } from 'react';
import { Fragment, jsxDEV as reactJsxDEV, type JSXSource } from 'react/jsx-dev-runtime';

export { Fragment };
type Hook = (type: unknown, props: unknown) => unknown;
const hook = (type: unknown, props: unknown): unknown => {
  const h = (globalThis as { __struktureSkinProps?: Hook }).__struktureSkinProps;
  return h ? h(type, props) : props;
};
export const jsxDEV = (type: ElementType, props: unknown, key: Key | undefined, isStatic: boolean, source?: JSXSource, self?: unknown): ReactElement =>
  reactJsxDEV(type, hook(type, props), key, isStatic, source, self);
