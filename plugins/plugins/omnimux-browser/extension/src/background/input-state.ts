import { modifierMask, type ModifierName } from './keys.ts'

/** Per-tab held keyboard modifiers, reset on navigation, detach, or close. */
export class InputState {
  private heldModifiers = new Set<ModifierName>()

  setModifier(modifier: ModifierName, pressed: boolean): void {
    if (pressed) this.heldModifiers.add(modifier)
    else this.heldModifiers.delete(modifier)
  }

  isModifierHeld(modifier: ModifierName): boolean {
    return this.heldModifiers.has(modifier)
  }

  modifiersMask(): number {
    return modifierMask([...this.heldModifiers])
  }

  modifiers(): ModifierName[] {
    return [...this.heldModifiers]
  }

  reset(): void {
    this.heldModifiers.clear()
  }
}

export class InputStateStore {
  private readonly states = new Map<number, InputState>()

  get(tabId: number): InputState {
    let state = this.states.get(tabId)
    if (state === undefined) {
      state = new InputState()
      this.states.set(tabId, state)
    }
    return state
  }

  reset(tabId: number): void {
    this.states.delete(tabId)
  }

  clear(): void {
    this.states.clear()
  }
}
