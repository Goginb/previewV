/** Lets F3 invoke the same bake operation as the active image editor's button. */
export const imageDrawBakeRegistry = new Map<string, () => void>()
