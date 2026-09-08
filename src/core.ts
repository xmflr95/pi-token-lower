import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const OUTPUT_BYTES = 6000;
export const MAX_BYTES_PER_OUTPUT = 2 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

export interface ArchiveIO {
  createDirectory(): Promise<string>;
  write(path: string, text: string): Promise<void>;
}

const diskIO: ArchiveIO = {
  async createDirectory() {
    const dir = await mkdtemp(join(tmpdir(), "pi-token-budget-"));
    await chmod(dir, 0o700);
    return dir;
  },
  async write(path, text) {
    try {
      await writeFile(path, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      // Do not delete a preexisting file on an exclusive-create collision.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        try { await unlink(path); } catch (cleanupError) {
          if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw new RetainedArchiveError();
        }
      }
      throw error;
    }
  },
};

class RetainedArchiveError extends Error {}

// Buffer boundaries are adjusted before decoding so UTF-8 code points stay intact.
export function excerpt(text: string, path: string, cap = OUTPUT_BYTES): string | undefined {
  const bytes = Buffer.from(text, "utf8");
  const notice = `\n\n[Incomplete excerpt: middle omitted, not a semantic summary. Original received output: ${bytes.length} UTF-8 bytes. Full received text archived at ${JSON.stringify(path)} (may already have been truncated by pi). Use the existing read tool with line-based offset/limit to retrieve omitted details before making decisions that depend on them. For a very long single line, use targeted search or bounded byte ranges via existing bash instead.]\n\n`;
  const available = cap - Buffer.byteLength(notice);
  if (available < 0 || bytes.length <= cap) return undefined;
  let head = Math.ceil(available / 2);
  while (head > 0 && (bytes[head]! & 0xc0) === 0x80) head--;
  let tail = bytes.length - Math.floor(available / 2);
  while (tail < bytes.length && (bytes[tail]! & 0xc0) === 0x80) tail++;
  const result = bytes.subarray(0, head).toString("utf8") + notice + bytes.subarray(tail).toString("utf8");
  return Buffer.byteLength(result) < bytes.length ? result : undefined;
}

export class TokenBudget {
  enabled = true;
  readonly stats = { processed: 0, clipped: 0, bytesRemoved: 0, archiveFailures: 0, budgetSkips: 0 };
  archiveDir: string | undefined;
  private directory: Promise<string> | undefined;
  private reservedBytes = 0;

  constructor(
    private readonly io: ArchiveIO = diskIO,
    private readonly limits = { maxBytesPerOutput: MAX_BYTES_PER_OUTPUT, maxArchiveBytes: MAX_ARCHIVE_BYTES },
  ) {}

  get archiveBytes(): number { return this.reservedBytes; }

  async process(event: { toolName: string; isError: boolean; content: unknown }, readActive: boolean) {
    if (!this.enabled || !readActive || event.toolName !== "bash" || event.isError !== false) return;
    // Combining blocks would lose boundaries and could change their meaning.
    if (!Array.isArray(event.content) || event.content.length !== 1) return;
    const block = event.content[0];
    // Unknown content metadata has no safe merge rule; leave such results intact.
    if (!block || block.type !== "text" || typeof block.text !== "string" ||
      Object.keys(block).some((key) => key !== "type" && key !== "text")) return;
    this.stats.processed++;
    const original = block.text;
    const size = Buffer.byteLength(original);
    if (size <= OUTPUT_BYTES) return;
    if (size > this.limits.maxBytesPerOutput || size > this.limits.maxArchiveBytes - this.reservedBytes) {
      this.stats.budgetSkips++;
      return;
    }
    // Reserve synchronously before any await, including directory creation.
    this.reservedBytes += size;
    let committed = false;
    try {
      this.directory ??= this.io.createDirectory().then((dir) => {
        this.archiveDir = dir;
        return dir;
      }).catch((error: unknown) => {
        this.directory = undefined;
        throw error;
      });
      const path = join(await this.directory, `${randomUUID()}.txt`);
      const shortened = excerpt(original, path);
      if (!shortened) return;
      await this.io.write(path, original);
      committed = true;
      this.stats.clipped++;
      this.stats.bytesRemoved += size - Buffer.byteLength(shortened);
      // Returning content alone leaves event details, usage, and error state to pi.
      return { content: [{ type: "text" as const, text: shortened }] };
    } catch (error) {
      // A partial file whose cleanup failed still consumes its full reservation.
      if (error instanceof RetainedArchiveError) committed = true;
      this.stats.archiveFailures++;
      return;
    } finally {
      if (!committed) this.reservedBytes -= size;
    }
  }
}
