/**
 * React's JSX runtime with inline colours in the skin: the app installs the props hook at startup (theme/skinProps.ts ›
 * installSkinProps). The runtime holds no state of its own — the dev server pre-bundles it, and a bundled copy of the
 * skin module would be a second skin that is never installed.
 */
import type { ElementType, Key, ReactElement } from 'react';
import { Fragment, jsx as reactJsx, jsxs as reactJsxs } from 'react/jsx-runtime';

export { Fragment };
type Hook = (type: unknown, props: unknown) => unknown;
const hook = (type: unknown, props: unknown): unknown => {
  const h = (globalThis as { __struktureSkinProps?: Hook }).__struktureSkinProps;
  return h ? h(type, props) : props;
};
export const jsx = (type: ElementType, props: unknown, key?: Key): ReactElement => reactJsx(type, hook(type, props), key);
export const jsxs = (type: ElementType, props: unknown, key?: Key): ReactElement => reactJsxs(type, hook(type, props), key);
