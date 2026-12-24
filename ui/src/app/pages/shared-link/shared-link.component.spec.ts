import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { ApiBaseServiceFactory } from 'jax-apiutils';
import { BehaviorSubject, Observable, of, throwError } from 'rxjs';

import { PENDING_TOKEN_KEY, SharedLinkComponent, tokenFromFragment } from './shared-link.component';
import { SessionService } from '../../services/session.service';

const TOKEN = 'A1b2_C3d4-E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';

describe('tokenFromFragment', () => {
  it('takes a token from a fragment, with or without its #', () => {
    expect(tokenFromFragment(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromFragment(TOKEN)).toBe(TOKEN);
  });

  it('refuses anything that is not a whole token', () => {
    expect(tokenFromFragment('')).toBeUndefined();
    expect(tokenFromFragment(null)).toBeUndefined();
    expect(tokenFromFragment('#short')).toBeUndefined();
    expect(tokenFromFragment(`#${TOKEN}<script>`)).toBeUndefined();
  });
});

describe('SharedLinkComponent', () => {
  let fixture: ComponentFixture<SharedLinkComponent>;
  let component: SharedLinkComponent;
  let posts: { path: string; body: unknown }[];
  let redeemAnswer: () => Observable<unknown>;
  let navigated: unknown[][];
  let state$: BehaviorSubject<{ loginAvailable: boolean; authenticated: boolean } | undefined>;
  let sessionStub: {
    state$: typeof state$;
    current: unknown;
    refresh: jest.Mock;
    signInUrl: (path: string) => string;
  };

  const apiStub = {
    post: (path: string, body: unknown) => {
      posts.push({ path, body });
      return redeemAnswer();
    },
  };

  async function create(hash: string, signedIn: boolean | undefined): Promise<void> {
    window.history.replaceState(null, '', `/shared${hash}`);
    state$ = new BehaviorSubject<{ loginAvailable: boolean; authenticated: boolean } | undefined>(
      signedIn === undefined ? undefined : { loginAvailable: true, authenticated: signedIn },
    );
    sessionStub = {
      state$,
      get current() {
        return state$.value;
      },
      refresh: jest.fn(),
      signInUrl: (path: string) => `/api/sessions/login?next=${encodeURIComponent(path)}`,
    };
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [SharedLinkComponent],
      providers: [
        { provide: ApiBaseServiceFactory, useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory },
        { provide: SessionService, useValue: sessionStub },
        provideRouter([]),
      ],
    }).compileComponents();
    jest.spyOn(TestBed.inject(Router), 'navigate').mockImplementation((commands, extras) => {
      navigated.push([commands, extras]);
      return Promise.resolve(true);
    });
    fixture = TestBed.createComponent(SharedLinkComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const host = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    posts = [];
    navigated = [];
    sessionStorage.clear();
    redeemAnswer = () => of({ object: { run_id: 31 } });
  });

  it('redeems the link for a signed-in user and opens the run, keeping the token off the address bar', async () => {
    await create(`#${TOKEN}`, true);

    expect(window.location.hash).toBe('');
    expect(posts).toEqual([{ path: '/tools/shared-links/redeem', body: { token: TOKEN } }]);
    expect(navigated).toEqual([[['/analyze'], { queryParams: { run: 31 }, replaceUrl: true }]]);
    expect(sessionStorage.getItem(PENDING_TOKEN_KEY)).toBeNull();
  });

  it('asks a signed-out visitor to sign in, keeps the token for their return, and redeems it then', async () => {
    await create(`#${TOKEN}`, false);

    expect(posts).toEqual([]);
    expect(component.needsSignIn).toBe(true);
    expect(sessionStorage.getItem(PENDING_TOKEN_KEY)).toBe(TOKEN);
    const signIn = host().querySelector('a.sign-in') as HTMLAnchorElement;
    expect(signIn.getAttribute('href')).toBe('/api/sessions/login?next=%2Fshared');
    // The token is not in the sign-in address.
    expect(signIn.getAttribute('href')).not.toContain(TOKEN);

    // Back from sign-in: the page opens without the fragment.
    state$.next({ loginAvailable: true, authenticated: true });
    expect(posts).toEqual([{ path: '/tools/shared-links/redeem', body: { token: TOKEN } }]);
    expect(navigated).toHaveLength(1);
  });

  it('uses a token kept from before sign-in when the page opens without one', async () => {
    sessionStorage.setItem(PENDING_TOKEN_KEY, TOKEN);

    await create('', true);

    expect(posts).toEqual([{ path: '/tools/shared-links/redeem', body: { token: TOKEN } }]);
  });

  it('waits for the session before doing anything', async () => {
    await create(`#${TOKEN}`, undefined);

    expect(posts).toEqual([]);
    expect(component.needsSignIn).toBe(false);
  });

  it('says a link without a token is incomplete', async () => {
    await create('', true);

    expect(posts).toEqual([]);
    expect(component.errorMessage).toContain('This link is incomplete');
  });

  it('keeps the token when the session turns out to have ended, and asks to sign in', async () => {
    redeemAnswer = () => throwError(() => ({ status: 401 }));

    await create(`#${TOKEN}`, true);

    expect(component.needsSignIn).toBe(true);
    expect(component.errorMessage).toBeUndefined();
    expect(sessionStorage.getItem(PENDING_TOKEN_KEY)).toBe(TOKEN);
    expect(sessionStub.refresh).toHaveBeenCalled();

    // The session check still says signed in: no loop of redeem attempts.
    state$.next({ loginAvailable: true, authenticated: true });
    expect(posts).toHaveLength(1);
    expect(component.needsSignIn).toBe(true);
  });

  it('explains a link that no longer works, and forgets it', async () => {
    redeemAnswer = () =>
      throwError(() => ({ status: 404, error: { detail: 'This share link does not work: it was turned off.' } }));

    await create(`#${TOKEN}`, true);

    expect(component.errorMessage).toBe('This share link does not work: it was turned off.');
    expect(navigated).toEqual([]);
    expect(sessionStorage.getItem(PENDING_TOKEN_KEY)).toBeNull();
    expect(host().textContent).toContain('This share link does not work');
  });
});
