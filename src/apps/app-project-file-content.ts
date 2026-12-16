import { PassThrough, type Writable } from "node:stream";
import { text } from "node:stream/consumers";

/** App documents use the file stream, not the small configuration-document reader. */
export async function readAppFileContent(store: { readTo(abs: string, dest: Writable): Promise<void> }, abs: string): Promise<string> {
  const output = new PassThrough();
  try {
    const [, content] = await Promise.all([store.readTo(abs, output), text(output)]);
    return content;
  } finally {
    output.destroy();
  }
}
