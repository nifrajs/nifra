// Only the response constructors have the original string. A body marked through the public
// mount API cannot supply bytes or a length for the in-process client's size check.
/** Original serialized text for in-process response length checks. */
export const residentBodyText = new WeakMap<Response, string>()
