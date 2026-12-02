import { Injectable, inject } from '@angular/core';
import { MessageService } from 'primeng/api';

import { describeHttpError, HttpFailure } from '../utils/http-error';

/**
 * The app's one toast surface (G3-790): the `<p-toast>` in the app shell shows these.
 *
 * For the outcome of something the user did -- added to the basket, saved a project, a save
 * that failed -- not for a page's own content failing to load, which the page says in place
 * (`describeHttpError`), where it stays until the user leaves. Toasts do not block the page.
 */
@Injectable({ providedIn: 'root' })
export class NotifyService {
  private readonly messages = inject(MessageService);

  success(summary: string, detail?: string): void {
    this.messages.add({ severity: 'success', summary, detail, life: 4000 });
  }

  info(summary: string, detail?: string): void {
    this.messages.add({ severity: 'info', summary, detail, life: 5000 });
  }

  /** A failure, said as `describeHttpError(error, action)` when `error` is an HTTP failure. */
  error(summary: string, error?: HttpFailure | string, action = 'do that'): void {
    const detail = typeof error === 'string' ? error : error ? describeHttpError(error, action) : undefined;
    this.messages.add({ severity: 'error', summary, detail, life: 10000 });
  }
}
