import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { Subscription } from 'rxjs';
import { CardModule } from 'primeng/card';
import { MessageModule } from 'primeng/message';
import { ProgressSpinnerModule } from 'primeng/progressspinner';

import { environment } from '../../../environments/environment';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';

/** Where a link's token waits while its visitor signs in: sign-in comes back without the `#`. */
export const PENDING_TOKEN_KEY = 'gw-shared-analysis-token';

/** A share link's token, as `new_token` makes them: URL-safe base64. */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

/** The token in a link's fragment (`/shared#<token>`), if it looks like one. */
export function tokenFromFragment(fragment: string | null | undefined): string | undefined {
  const token = (fragment ?? '').replace(/^#/, '').trim();
  return TOKEN.test(token) ? token : undefined;
}

/**
 * What a share link opens (G3-845): `/shared#<token>`.
 *
 * The token is in the fragment, which the browser does not send, so it reaches the API only in
 * the body of `POST /tools/shared-links/redeem` -- never a URL a server logs. Links work only for
 * signed-in users: a signed-out visitor's token waits in this tab's session storage while they
 * sign in (sign-in returns without the fragment), and is used once they are back.
 *
 * Redeeming admits the user to the analysis while the link lasts, then opens it on the Analyze
 * page like any other run.
 */
@Component({
  selector: 'app-shared-link',
  imports: [CardModule, MessageModule, ProgressSpinnerModule, RouterLink],
  template: `
    <div class="p-3 shared-link-page">
      <p-card header="Shared analysis">
        @if (errorMessage) {
          <p-message severity="error" icon="pi pi-times-circle" [text]="errorMessage" styleClass="w-full mb-3" />
          <a routerLink="/analyses">Your analyses</a>
        } @else if (needsSignIn) {
          <p-message severity="info" icon="pi pi-info-circle" styleClass="w-full">
            <span>
              Someone shared an analysis with you. Sign in to open it.
              @if (session.current?.loginAvailable) {
                <a class="ml-1 sign-in" [href]="signInHref">Sign in</a>
              }
            </span>
          </p-message>
        } @else {
          <div class="flex align-items-center gap-2">
            <p-progressSpinner styleClass="w-2rem h-2rem" strokeWidth="6" />
            <span>Opening the shared analysis…</span>
          </div>
        }
      </p-card>
    </div>
  `,
})
export class SharedLinkComponent implements OnInit, OnDestroy {
  private readonly changes = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  readonly session = inject(SessionService);
  private readonly api: ApiBaseService = inject(ApiBaseServiceFactory).create(environment.urls.geneWeaverApi);

  needsSignIn = false;
  errorMessage?: string;
  /** Sign in, coming back here -- under whatever path the app is served from (`/next/`). */
  readonly signInHref = this.session.signInUrl(new URL('shared', document.baseURI).pathname);
  private token?: string;
  private sessionChanges?: Subscription;
  private redeeming = false;
  /** The API said the session had ended: wait for a real sign-in, which reloads this page. */
  private sessionEnded = false;

  ngOnInit(): void {
    const fromLink = tokenFromFragment(window.location.hash);
    if (fromLink) {
      sessionStorage.setItem(PENDING_TOKEN_KEY, fromLink);
      // Off the address bar, so it is not left in view or in a copied address.
      history.replaceState(history.state, '', window.location.pathname + window.location.search);
    }
    this.token = fromLink ?? tokenFromFragment(sessionStorage.getItem(PENDING_TOKEN_KEY));
    if (!this.token) {
      this.errorMessage = 'This link is incomplete: copy the whole link you were sent, and open it again.';
      return;
    }
    this.sessionChanges = this.session.state$?.pipe(renderAfter(this.changes)).subscribe((state) => {
      if (!state) {
        return;
      }
      this.needsSignIn = !state.authenticated || this.sessionEnded;
      if (state.authenticated && !this.sessionEnded) {
        this.redeem();
      }
    });
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
  }

  private redeem(): void {
    if (this.redeeming || !this.token) {
      return;
    }
    this.redeeming = true;
    this.api
      .post<{ run_id: number }>('/tools/shared-links/redeem', { token: this.token })
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          sessionStorage.removeItem(PENDING_TOKEN_KEY);
          const runId = response.object?.run_id;
          if (typeof runId === 'number') {
            this.router.navigate(['/analyze'], { queryParams: { run: runId }, replaceUrl: true });
          } else {
            this.errorMessage = 'The shared analysis could not be opened.';
          }
        },
        error: (error: HttpFailure) => {
          this.redeeming = false;
          if (error?.status === 401) {
            // The session ended: keep the token for when they are back from signing in.
            this.sessionEnded = true;
            this.needsSignIn = true;
            this.session.refresh();
            return;
          }
          sessionStorage.removeItem(PENDING_TOKEN_KEY);
          this.errorMessage = describeHttpError(error, 'open this shared analysis');
        },
      });
  }
}
