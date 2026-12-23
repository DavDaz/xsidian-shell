/** An error whose message is meant for the person running xsidian. */
export class XsidianError extends Error {
  override name = 'XsidianError'
}
