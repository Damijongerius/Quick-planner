import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AttachmentValidationError,
  MAX_ATTACHMENT_BYTES,
  attachmentUrl,
  buildStorageKey,
  contentDispositionFilename,
  deleteAttachmentFile,
  deleteProjectAttachmentsDir,
  detectMimeFromBytes,
  isAttachmentKind,
  isImageMime,
  readAttachmentFile,
  resolveStoragePath,
  sanitizeFilename,
  saveAttachmentFile,
  validateAttachmentUpload,
} from "../storage/attachments";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF89_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00", "ascii");
const GIF87_BYTES = Buffer.from("GIF87a\x01\x00\x01\x00", "ascii");
const WEBP_BYTES = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "ascii");
const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "ascii");

test("detectMimeFromBytes identifies PNG, JPEG, GIF, WEBP, and PDF", () => {
  assert.equal(detectMimeFromBytes(PNG_BYTES), "image/png");
  assert.equal(detectMimeFromBytes(JPEG_BYTES), "image/jpeg");
  assert.equal(detectMimeFromBytes(GIF89_BYTES), "image/gif");
  assert.equal(detectMimeFromBytes(GIF87_BYTES), "image/gif");
  assert.equal(detectMimeFromBytes(WEBP_BYTES), "image/webp");
  assert.equal(detectMimeFromBytes(PDF_BYTES), "application/pdf");
});

test("detectMimeFromBytes rejects SVG, HTML, executables, and arbitrary text", () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");
  const html = Buffer.from("<!DOCTYPE html><html><script>alert(1)</script></html>", "utf8");
  const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]); // PE MZ header
  const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]); // ELF binary
  const riffNonWebp = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "ascii"); // WAV file
  const plainText = Buffer.from("hello world", "utf8");

  assert.equal(detectMimeFromBytes(svg), null);
  assert.equal(detectMimeFromBytes(html), null);
  assert.equal(detectMimeFromBytes(exe), null);
  assert.equal(detectMimeFromBytes(elf), null);
  assert.equal(detectMimeFromBytes(riffNonWebp), null);
  assert.equal(detectMimeFromBytes(plainText), null);
  assert.equal(detectMimeFromBytes(new Uint8Array(0)), null);
});

test("validateAttachmentUpload enforces magic bytes, MIME consistency, imagesOnly, and size limit", () => {
  const okPng = validateAttachmentUpload(PNG_BYTES, {
    reportedMime: "image/png",
    originalFilename: "screenshot.png",
  });
  assert.deepEqual(okPng, {
    mimeType: "image/png",
    ext: "png",
    filename: "screenshot.png",
    sizeBytes: PNG_BYTES.byteLength,
  });

  // Normalizes image/jpg alias and accepts application/octet-stream fallback
  const okJpg = validateAttachmentUpload(JPEG_BYTES, {
    reportedMime: "image/jpg",
    originalFilename: "photo.jpg",
  });
  assert.equal(okJpg.mimeType, "image/jpeg");
  assert.equal(okJpg.ext, "jpg");

  const okOctet = validateAttachmentUpload(PDF_BYTES, {
    reportedMime: "application/octet-stream",
    originalFilename: "spec.pdf",
  });
  assert.equal(okOctet.mimeType, "application/pdf");

  // Rejects empty file
  assert.throws(
    () => validateAttachmentUpload(new Uint8Array(0), { reportedMime: "image/png" }),
    (err) => err instanceof AttachmentValidationError && /empty/i.test(err.message)
  );

  // Rejects SVG even when claiming image/png
  const svg = Buffer.from("<svg><script>alert(1)</script></svg>", "utf8");
  assert.throws(
    () => validateAttachmentUpload(svg, { reportedMime: "image/png", originalFilename: "evil.png" }),
    AttachmentValidationError
  );

  // Rejects mismatched reported MIME (PNG bytes claiming text/html)
  assert.throws(
    () => validateAttachmentUpload(PNG_BYTES, { reportedMime: "text/html", originalFilename: "x.html" }),
    AttachmentValidationError
  );

  // Rejects PDF when imagesOnly is true
  assert.throws(
    () => validateAttachmentUpload(PDF_BYTES, { reportedMime: "application/pdf", imagesOnly: true }),
    (err) => err instanceof AttachmentValidationError && /only image/i.test(err.message)
  );

  // Rejects oversized payloads (> 10 MB)
  const oversized = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
  oversized.set(PNG_BYTES, 0);
  assert.throws(
    () => validateAttachmentUpload(oversized, { reportedMime: "image/png" }),
    (err) => err instanceof AttachmentValidationError && /10 MB/i.test(err.message)
  );
});

test("sanitizeFilename strips paths, control characters, leading dots, and enforces length", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\temp\\nested\\report.pdf"), "report.pdf");
  assert.equal(sanitizeFilename("hello\r\n\t\x00world.png"), "hello world.png");
  assert.equal(sanitizeFilename("...hidden.png"), "hidden.png");
  assert.equal(sanitizeFilename("   ", "pdf"), "file.pdf");
  assert.equal(sanitizeFilename(null, "png"), "file.png");

  const longName = `${"a".repeat(200)}.pdf`;
  const truncated = sanitizeFilename(longName, "pdf");
  assert.ok(truncated.length <= 120);
  assert.ok(truncated.endsWith(".pdf"));
});

test("buildStorageKey and resolveStoragePath prevent directory traversal", () => {
  const root = path.resolve(os.tmpdir(), "qp-uploads-test-root");
  const key = buildStorageKey("proj_123", "png");
  assert.match(key, /^proj_123\/[a-f0-9-]{36}\.png$/);

  const resolved = resolveStoragePath(key, root);
  assert.ok(resolved.startsWith(root + path.sep));

  assert.throws(() => buildStorageKey("../escape", "png"), AttachmentValidationError);
  assert.throws(() => buildStorageKey("proj_123", "svg"), AttachmentValidationError);

  const maliciousKeys = [
    "",
    "../secret.txt",
    "proj_123/../../etc/passwd",
    "/etc/passwd",
    "C:\\Windows\\System32\\cmd.exe",
    "proj_123/00000000-0000-0000-0000-000000000000.svg",
    "proj_123/file\0.png",
  ];
  for (const bad of maliciousKeys) {
    assert.throws(() => resolveStoragePath(bad, root), AttachmentValidationError, `Should reject: ${bad}`);
  }
});

test("saveAttachmentFile, readAttachmentFile, and deleteAttachmentFile round-trip safely", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "qp-att-test-"));
  try {
    const storageKey = await saveAttachmentFile("proj_abc", PNG_BYTES, "png", tempRoot);
    const readBack = await readAttachmentFile(storageKey, tempRoot);
    assert.deepEqual(new Uint8Array(readBack), PNG_BYTES);

    await deleteAttachmentFile(storageKey, tempRoot);
    // Deleting again should not throw (ENOENT ignored)
    await deleteAttachmentFile(storageKey, tempRoot);

    await assert.rejects(() => readAttachmentFile(storageKey, tempRoot));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("deleteProjectAttachmentsDir removes project files, ignores missing dirs, and blocks traversal", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "qp-proj-dir-test-"));
  try {
    const key1 = await saveAttachmentFile("proj_del", PNG_BYTES, "png", tempRoot);
    const key2 = await saveAttachmentFile("proj_del", PDF_BYTES, "pdf", tempRoot);
    const siblingKey = await saveAttachmentFile("proj_keep", JPEG_BYTES, "jpg", tempRoot);

    await deleteProjectAttachmentsDir("proj_del", tempRoot);

    await assert.rejects(() => readAttachmentFile(key1, tempRoot));
    await assert.rejects(() => readAttachmentFile(key2, tempRoot));
    await assert.rejects(() => fs.stat(path.join(tempRoot, "proj_del")));

    // Sibling project directory remains intact
    const siblingBytes = await readAttachmentFile(siblingKey, tempRoot);
    assert.deepEqual(new Uint8Array(siblingBytes), JPEG_BYTES);

    // Deleting a non-existent project directory succeeds silently
    await deleteProjectAttachmentsDir("proj_missing", tempRoot);

    // Rejects invalid or traversal project IDs without affecting existing files
    const maliciousIds = [
      "",
      ".",
      "..",
      "../escape",
      "proj_keep/..",
      "proj_keep\\nested",
      "/etc/passwd",
      "proj\0evil",
      "a".repeat(65),
    ];
    for (const badId of maliciousIds) {
      await assert.rejects(
        () => deleteProjectAttachmentsDir(badId, tempRoot),
        AttachmentValidationError,
        `Should reject projectId: ${badId}`
      );
    }

    const stillThere = await readAttachmentFile(siblingKey, tempRoot);
    assert.deepEqual(new Uint8Array(stillThere), JPEG_BYTES);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("helper utilities format URLs, kinds, image checks, and Content-Disposition safely", () => {
  assert.equal(attachmentUrl("proj_1", "att_2"), "/api/projects/proj_1/attachments/att_2");
  assert.equal(isAttachmentKind("ATTACHMENT"), true);
  assert.equal(isAttachmentKind("PROJECT_ICON"), true);
  assert.equal(isAttachmentKind("PROJECT_COVER"), true);
  assert.equal(isAttachmentKind("NODE_COVER"), true);
  assert.equal(isAttachmentKind("INLINE"), true);
  assert.equal(isAttachmentKind("UNKNOWN"), false);

  assert.equal(isImageMime("image/png"), true);
  assert.equal(isImageMime("image/svg+xml"), false);
  assert.equal(isImageMime("application/pdf"), false);

  const disp = contentDispositionFilename('my "bad"\r\nfile.pdf');
  assert.ok(!disp.includes("\r") && !disp.includes("\n"));
  assert.ok(disp.startsWith('filename="my _bad___file.pdf"'));
});
