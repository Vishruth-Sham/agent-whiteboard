import { describe, expect, it } from 'vitest'
import { parseCommand } from '../../../src/editor/commands.ts'

describe('plain-words board commands', () => {
  it.each([
    ['clear the screen', { type: 'clear' }],
    ['Clear', { type: 'clear' }],
    ['please wipe the board.', { type: 'clear' }],
    ['erase everything', { type: 'clear' }],
    ['delete everything on the board', { type: 'clear' }],
    ['start a new note called Physics 101', { type: 'newBoard', title: 'Physics 101' }],
    ['new board named "Attention notes"', { type: 'newBoard', title: 'Attention notes' }],
    ['create a new page with the name Week 3', { type: 'newBoard', title: 'Week 3' }],
    ['new note', { type: 'newBoard', title: null }],
    ['rename this board to Linear algebra', { type: 'rename', title: 'Linear algebra' }],
    ['undo that', { type: 'undo' }],
    ['zoom to fit', { type: 'fit' }],
  ])('%s', (text, want) => expect(parseCommand(text)).toEqual(want))

  it.each([
    'why does clearing the cache help?',
    'clear explanation of eigenvectors please',
    'what is a new board game idea',
    'undo the derivation step by step and explain',
    '',
  ])('leaves questions for the model: %s', (text) => expect(parseCommand(text)).toBeNull())
})
