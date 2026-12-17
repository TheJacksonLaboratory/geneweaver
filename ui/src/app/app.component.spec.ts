import { TestBed } from '@angular/core/testing';
import { AppComponent } from './app.component';
import { RouterModule } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SessionService } from './services/session.service';
import { MessageService } from 'primeng/api';
import { BASKET_STORAGE_KEY, BasketService } from './services/basket.service';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent, RouterModule.forRoot([])],
      providers: [
        MessageService,
        {
          provide: SessionService,
          useValue: {
            state$: new BehaviorSubject({ loginAvailable: true, authenticated: false }),
            signInUrl: () => '/api/sessions/login',
            signOutUrl: () => '/api/sessions/logout',
          },
        },
      ],
    }).compileComponents();
  });

  it(`should have as title 'Geneweaver'`, () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app.title).toEqual('Geneweaver');
  });

  it('offers sign-in when signed out', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const link = fixture.nativeElement.querySelector('a[href="/api/sessions/login"]');
    expect(link?.textContent).toContain('Sign in');
  });

  it('signs out with a form POST, not a link', async () => {
    const service = TestBed.inject(SessionService) as unknown as {
      state$: BehaviorSubject<unknown>;
    };
    service.state$.next({ loginAvailable: true, authenticated: true, email: 'a@jax.org' });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const form: HTMLFormElement = fixture.nativeElement.querySelector('form');
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/api/sessions/logout');
    expect(form.querySelector('button')?.textContent).toContain('Sign out');
    expect(fixture.nativeElement.querySelector('a[href="/api/sessions/logout"]')).toBeNull();
  });

  it('shows the basket and its count on every page (G3-790)', () => {
    localStorage.removeItem(BASKET_STORAGE_KEY);
    const fixture = TestBed.createComponent(AppComponent);
    const basket = TestBed.inject(BasketService);
    basket.clear();
    fixture.detectChanges();
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a.basket-link');
    expect(link.getAttribute('href')).toBe('/basket');
    expect(link.querySelector('.basket-count')?.textContent).toBe('0');
    basket.add([{ id: 1, name: 'A' }]);
    fixture.detectChanges();
    expect(link.querySelector('.basket-count')?.textContent).toBe('1');
    expect(link.getAttribute('aria-label')).toBe('Basket, 1 gene set');
  });

  it('has the toast outlet that NotifyService reports to', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('p-toast')).not.toBeNull();
  });
  it('leads back to the search from the logo and name in the header', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const home: HTMLAnchorElement = fixture.nativeElement.querySelector('a.home-link');
    expect(home.getAttribute('href')).toBe('/');
    expect(home.querySelector('img')?.getAttribute('src')).toBe('geneweaver-logo.png');
    expect(home.textContent).toContain('Geneweaver');
    expect(fixture.nativeElement.textContent).not.toContain('A new search experiment');
  });

  it('shows the version in the footer, not the header', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const footer: HTMLElement = fixture.nativeElement.querySelector('footer.app-footer');
    expect(footer.querySelector('.app-version')?.textContent).toBe(`v${app.version}`);
    expect(fixture.nativeElement.querySelector('.gw-banner').textContent).not.toContain(`v${app.version}`);
  });
});
