/** WEB REMOTE's footer [0.62.0]: StruKture is free software, and every page it serves says where its source is. */
import { SOURCE_URL } from '@/engine/notice';

export function SourceFooter() {
  return (
    <div className="rm-source">StruKture — free software (AGPL-3.0) · <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">source</a></div>
  );
}
