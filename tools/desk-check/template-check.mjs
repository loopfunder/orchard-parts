// Project-owned local and registry check adapter for orchard-parts.
import { join } from 'node:path';
import { readBaseJson } from './lib/common.mjs';
import { loadExistingPartsContext, verifyPartBundle } from './street-part.mjs';

export async function runTemplateCheck(submission) {
  const item = readBaseJson(join(submission.root, 'desk/items', `${submission.itemId}.json`), { unsignedIntegers: false });
  const obstaclesDoc = readBaseJson(join(submission.root, 'desk/obstacles.json'), { unsignedIntegers: false });
  const { fingerprints, placedObstacles } = loadExistingPartsContext(join(submission.root, 'parts'), submission.itemId);
  return verifyPartBundle({
    itemId: submission.itemId,
    files: submission.files,
    spec: item.spec,
    obstacles: [...(obstaclesDoc.obstacles ?? []), ...placedObstacles],
    existingFingerprints: fingerprints,
    bundleSha256: submission.bundleSha256 ?? '',
  });
}
