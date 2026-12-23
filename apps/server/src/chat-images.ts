// The images of chats, on this computer (self-hosted Madison, MADISON_AUTH=local). One folder per chat in the data folder of
// this service, which only this service's user can enter: Claude Code and the agent's shell cannot read it.
//   <dataDir>/chat-images/<sessionId>/<messageId>-<n>.<ext>
// Every part of a path is made here from an id that is 24 lowercase hex characters, a small number and an extension that comes
// from the bytes. No part of a path comes from a browser as it is, and a name in the folder is never followed as a link.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { sniffMediaType } from './images.ts'
import { HttpError, invalid, notFound } from './types.ts'

const ID = /^[0-9a-f]{24}$/
const NAME = /^([0-9a-f]{24})-([0-4])\.(png|jpg|gif|webp)$/
const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
const MEDIA_TYPE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** Most images of one message (the schema of the message says the same), so also the highest index. */
const MAX_IMAGES_PER_MESSAGE = 5
/** Never read more than the limit of one image: a bigger file is not one of ours. */
const MAX_FILE_BYTES = 4 * 1024 * 1024

/** What the route sends with an image: it is shown on its own page too, so it may run nothing and load nothing. */
export const IMAGE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'Cache-Control': 'private, no-store',
}

export type StoredImage = { data: Buffer<ArrayBuffer>; mediaType: string }

export class ChatImages {
  readonly root: string

  constructor(root: string) {
    this.root = root
  }

  private folder(sessionId: string): string {
    if (!ID.test(sessionId)) throw invalid('session id is not valid')
    return join(this.root, sessionId)
  }

  /** Writes the images of one message. Where one fails, the ones before it are removed again, so a message that fails leaves no file. */
  save(sessionId: string, messageId: string, images: { data: Buffer }[]): void {
    if (!ID.test(messageId)) throw invalid('message id is not valid')
    if (images.length > MAX_IMAGES_PER_MESSAGE) throw invalid('too many images')
    const folder = this.folder(sessionId)
    const written: string[] = []
    const partials: string[] = []
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      // What an earlier try of this message left (a crash, another type at the same index) goes first: one file per index.
      this.discardMessage(sessionId, messageId)
      images.forEach((image, index) => {
        const mediaType = sniffMediaType(image.data)
        const extension = mediaType ? EXTENSION[mediaType] : undefined
        if (!extension) throw invalid('image is not a PNG, JPEG, GIF or WebP')
        const file = join(folder, `${messageId}-${index}.${extension}`)
        const partial = `${file}.partial`
        partials.push(partial)
        // `wx` on a name that is free: never through a link. A rename puts a link that is at `file` aside, it does not follow it.
        rmSync(partial, { force: true })
        writeFileSync(partial, image.data, { mode: 0o600, flag: 'wx' })
        renameSync(partial, file)
        written.push(file)
      })
    } catch (err) {
      for (const file of written) rmSync(file, { force: true })
      for (const partial of partials) rmSync(partial, { force: true })
      throw err
    }
  }

  /** The image `index` of a message, or the 404 that the route answers. A name that is not a plain file in the chat's folder is not found. */
  read(sessionId: string, messageId: string, index: number): StoredImage {
    if (!ID.test(messageId) || !Number.isInteger(index) || index < 0 || index >= MAX_IMAGES_PER_MESSAGE) throw notFound('image not found')
    const folder = this.folder(sessionId)
    let names: string[]
    try {
      // The folder of the chat must be a real folder, not a link to another one.
      if (!lstatSync(folder).isDirectory()) throw notFound('image not found')
      names = readdirSync(folder)
    } catch {
      throw notFound('image not found')
    }
    // The extension is not known to the caller: find the one file of this message and index.
    const name = names.find((n) => n.startsWith(`${messageId}-${index}.`) && NAME.test(n))
    if (!name) throw notFound('image not found')
    const file = join(folder, name)
    let fd: number | null = null
    try {
      // The name must be a plain file now, and still the same file once it is open (no link put in its place between the two).
      const before = lstatSync(file)
      if (!before.isFile()) throw notFound('image not found')
      fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.size > MAX_FILE_BYTES)
        throw notFound('image not found')
      const data = readFileSync(fd)
      const extension = NAME.exec(name)![3]!
      // The type of the file is what its bytes say, not only its name.
      if (sniffMediaType(data) !== MEDIA_TYPE[extension]) throw notFound('image not found')
      return { data, mediaType: MEDIA_TYPE[extension]! }
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw notFound('image not found')
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  /** Deletes the folder of a chat with everything in it. Nothing is left when it returns; no folder is not an error. */
  removeSession(sessionId: string): void {
    rmSync(this.folder(sessionId), { recursive: true, force: true })
  }

  /** Removes the files of one message, for a message that was stored and then not accepted. */
  discardMessage(sessionId: string, messageId: string): void {
    if (!ID.test(messageId)) return
    const folder = this.folder(sessionId)
    let names: string[]
    try {
      names = readdirSync(folder)
    } catch {
      return
    }
    for (const name of names) if (name.startsWith(`${messageId}-`)) rmSync(join(folder, name), { force: true })
  }

  /** Whether the chat has a folder here, for a test and for the sweep. */
  has(sessionId: string): boolean {
    try {
      return lstatSync(this.folder(sessionId)).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * Removes the folders of chats that `exists` does not know: what a restored database or an interrupted delete leaves.
   * Anything in the folder that is not a chat's own folder (another name, a file) goes too. Returns counts only.
   */
  sweep(exists: (sessionId: string) => boolean): { folders: number; kept: number } {
    let folders = 0
    let kept = 0
    let names: string[]
    try {
      names = readdirSync(this.root)
    } catch {
      return { folders, kept }
    }
    for (const name of names) {
      if (ID.test(name) && exists(name)) {
        kept += 1
        continue
      }
      // The name was read from the folder: it is removed by that name under the root, as a link when it is one, never through it.
      rmSync(join(this.root, name), { recursive: true, force: true })
      folders += 1
    }
    return { folders, kept }
  }
}
