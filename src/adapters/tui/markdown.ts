// What the agent answered, shown with its format. It is text of a model: it gets colors and web links, nothing else.
import { Markdown, Text, truncateToWidth, type Component, type DefaultTextStyle, type MarkdownTheme } from '@earendil-works/pi-tui'
import { cleanLines, colorsOnly } from '../report.ts'
import { bold, cyan, dim, green, italic, strikethrough, underline } from './paint.ts'

const THEME: MarkdownTheme = {
  heading: cyan,
  link: cyan,
  linkUrl: dim,
  code: green,
  codeBlock: green,
  codeBlockBorder: dim,
  quote: dim,
  quoteBorder: dim,
  hr: dim,
  listBullet: cyan,
  bold,
  italic,
  underline,
  strikethrough,
  // A text must not be able to hide where it leads, or lead to a file.
  showLinkUrls: true,
  resolveLink: (href) => (/^https?:\/\//i.test(href) ? href : undefined),
}

/** What the agent reasons, told apart from what it says. */
export const thought = (text: string) => markdown(text, { color: cyan, italic: true })

/** Said of a thought its provider does not let be read. */
export const hiddenThought = (): Component => new Text(italic(cyan('[Reasoning redacted]')), 0, 0)

export function markdown(text: string, look?: DefaultTextStyle): Component {
  const safe = cleanLines(text)
  // Without the other two a `$NAME` is read as a formula, and a list numbered 1 and 3 comes out as 1 and 2.
  const formatted = new Markdown(safe, 0, 0, THEME, look, { renderLatex: false, preserveOrderedListMarkers: true, preserveBackslashEscapes: true })
  const plain = new Text(safe, 0, 0)

  return {
    render(width) {
      try {
        // The screen stops on a line wider than it is.
        return formatted.render(width).map((line) => truncateToWidth(colorsOnly(line), width))
      } catch {
        return plain.render(width)
      }
    },
    invalidate: () => formatted.invalidate(),
  }
}
