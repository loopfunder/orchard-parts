export function workTitle(item) {
  return (item.built && item.part?.title) || item.title;
}

export function workMaker(item) {
  return item.builder || 'Maker unlisted';
}

export function matchesPublishedMaker(item, handle) {
  if (!item?.built || !item.builder || typeof handle !== 'string') return false;
  return item.builder.toLowerCase() === handle.toLowerCase();
}
