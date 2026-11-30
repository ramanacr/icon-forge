/** Normalise Windows backslashes so path-pattern checks behave the same on every platform. */
export const toPosixPath = path => path.replaceAll('\\', '/');

/** True when an esbuild resolve importer lives inside the `paper` package's `dist/` directory. */
export const isPaperDistImporter = importer => toPosixPath(importer).includes('/paper/dist/');
