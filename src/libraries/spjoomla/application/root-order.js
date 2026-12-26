export const ROOT_ORDER_FIELD = 'includedSeq';
export const ROOT_ORDER_PATTERN = /^[1-9][0-9]*$/;
export const ROOT_FIELDS = ['id', 'baseUrl', 'inventoryHash', 'immutable', 'discover', ROOT_ORDER_FIELD];

const ordered = root => typeof root?.[ROOT_ORDER_FIELD] === 'string' && ROOT_ORDER_PATTERN.test(root[ROOT_ORDER_FIELD]);

export function nextRootOrder(roots = []) {
  const maximum = roots.reduce((value, root) => {
    const sequence = ordered(root) ? BigInt(root[ROOT_ORDER_FIELD]) : 0n;
    return value > sequence ? value : sequence;
  }, 0n);
  return (maximum + 1n).toString();
}

/* A root without a recorded sequence predates ordered roots; legacy ties use
 * their stored array position. Folder names, versions and file dates are never
 * evidence of approval order. */
export function rootsInInsertionOrder(roots = []) {
  return roots.map((root, index) => {
    const rawSequence = root?.[ROOT_ORDER_FIELD];
    const ordered = typeof rawSequence === 'string' && ROOT_ORDER_PATTERN.test(rawSequence);
    return { root, index, ordered, sequence: ordered ? BigInt(rawSequence) : 0n };
  }).sort((left, right) => Number(left.ordered) - Number(right.ordered)
    || (left.ordered ? (left.sequence < right.sequence ? -1 : left.sequence > right.sequence ? 1 : 0) : 0)
    || left.index - right.index);
}
