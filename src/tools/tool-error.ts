/**
 * A failure the model can act on: a wrong argument, a document that is not
 * there, a citation without its law. Its message goes back to the model, so
 * it says what to do next. Any other error is reported as an internal error,
 * without details.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}
