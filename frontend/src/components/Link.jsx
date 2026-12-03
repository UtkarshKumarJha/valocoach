import React from 'react';

/** A real link (middle-click, copy address) that navigates in-app on a plain click. */
export default function Link({ to, go, ...rest }) {
  return <a href={to} {...rest} onClick={e => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(to);
  }} />;
}
