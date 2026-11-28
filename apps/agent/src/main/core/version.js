// @ts-check
/** Compares two x.y.z versions: negative, zero or positive. Anything unreadable counts as 0.0.0. */
export function compareVersions(
  /** @type {string | null | undefined} */ a,
  /** @type {string | null | undefined} */ b,
) {
  const parse = (/** @type {any} */ v) => {
    const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})/.exec(String(v ?? ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
