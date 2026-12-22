// 画布: which files of a drop become cards, tested without a window.
import { test, expect } from "@playwright/test";
import { DROP_MAX_BYTES, isFileDrag, sortDrop } from "../src/canvas/fileDrop";

const file = (name: string, type = "", size = 10) => ({ name, type, size });

test("PNG, JPEG and WebP are taken, by type or by name, in their order", () => {
  const files = [
    file("a.PNG"),
    file("b", "image/jpeg"),
    file("c.webp", "image/webp"),
    file("d.jpeg"),
    file("e.jpg"),
  ];
  expect(sortDrop(files)).toEqual({
    images: files,
    unsupported: [],
    tooLarge: [],
  });
});

test("other files, folders and pictures of other kinds are not", () => {
  const files = [
    file("notes.txt", "text/plain"),
    file("clip.mp4", "video/mp4"),
    file("folder"),
    file("anim.gif", "image/gif"),
    file("draw.svg", "image/svg+xml"),
    file("photo.png.exe"),
  ];
  expect(sortDrop(files).unsupported).toEqual(files);
  expect(sortDrop(files).images).toEqual([]);
});

test("a picture over 32 MB is set apart; 32 MB itself is taken", () => {
  const ok = file("ok.png", "image/png", DROP_MAX_BYTES);
  const big = file("big.png", "image/png", DROP_MAX_BYTES + 1);
  expect(sortDrop([ok, big])).toEqual({
    images: [ok],
    unsupported: [],
    tooLarge: [big],
  });
});

test("only a drag that carries files is a file drag", () => {
  expect(isFileDrag(["Files"])).toBe(true);
  expect(isFileDrag(["text/plain", "text/uri-list"])).toBe(false);
  expect(isFileDrag([])).toBe(false);
});
