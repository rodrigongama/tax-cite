import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { withTraceContent } from './trace-content.js';

/**
 * Marks an HTTP request's model calls as public when no API key made it: an
 * anonymous caller reaches only public data (legislation, PNCP contracts) and
 * the demo's questions. A request with a key may carry a client's documents,
 * so its calls stay private and the trace receives no text.
 */
@Injectable()
export class TraceContentInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<{ user?: unknown }>();
    const content = request.user ? 'private' : 'public';
    // The subscription runs the handler, so it must start inside the scope.
    return new Observable((subscriber) =>
      withTraceContent(content, () => next.handle().subscribe(subscriber)),
    );
  }
}
