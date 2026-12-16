/** Test helpers: a real PNG encoder and request builders. */
import { crc32, deflateSync } from 'node:zlib'
import type { AskRequest, Origin, SceneItem } from '../../../shared/contracts.ts'

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([len, body, sum])
}

/** A valid 8-bit RGB PNG filled with white. */
export function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0xff)])
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

let rev = 0

export function textItem(id: string, source: string, y = 0, by: Origin = 'human', extra: Partial<SceneItem> = {}): SceneItem {
  return {
    id,
    kind: 'text',
    bounds: { x: 0, y, w: 300, h: 28 },
    source,
    format: 'plain',
    createdBy: by,
    lastEditedBy: by,
    contentBy: by,
    geometryBy: by,
    lastActionKind: 'create',
    modifiedRev: ++rev,
    ...extra,
  }
}

export function inkItem(id: string, bounds: SceneItem['bounds']): SceneItem {
  return {
    id,
    kind: 'ink',
    bounds,
    createdBy: 'human',
    lastEditedBy: 'human',
    contentBy: 'human',
    geometryBy: 'human',
    lastActionKind: 'create',
    modifiedRev: ++rev,
  }
}

export function makeRequest(objects: SceneItem[], primaryIds: string[], over: Partial<AskRequest> = {}): AskRequest {
  const png = makePng(8, 4)
  return {
    protocol: 1,
    runId: `run-${Math.random().toString(36).slice(2, 10)}`,
    boardId: 'board1',
    capturedRev: 7,
    focus: {
      mode: 'text',
      primaryIds,
      recentIds: primaryIds,
      focusBounds: { x: 0, y: 0, w: 300, h: 300 },
    },
    objects,
    crops: [{ worldBounds: { x: -10, y: -10, w: 400, h: 200 }, width: 8, height: 4, pngBase64: png.toString('base64') }],
    omittedSupportCount: 0,
    ...over,
  }
}

/** The agent's Scene A answer as it would sit on the board. */
export function walkthrough(values = 'Values are [8, 4].'): SceneItem[] {
  return [
    textItem('lead', 'Q helps decide how much to read from each token. V supplies what gets mixed.', 40, 'agent'),
    textItem('scores', 'Scaled query–key scores are [ln 3, 0].', 120, 'agent'),
    textItem('weights', 'Softmax gives weights [0.75, 0.25].', 160, 'agent'),
    textItem('values', values, 200, 'agent'),
    textItem('output', '0.75 \\times 8 + 0.25 \\times 4 = 7', 240, 'agent', { format: 'math' }),
  ]
}
