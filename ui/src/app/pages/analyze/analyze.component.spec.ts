import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ApiBaseServiceFactory } from 'jax-apiutils';
import { BehaviorSubject, Observable, of, Subject, throwError } from 'rxjs';

import { AnalyzeComponent, RUN_POLL_INTERVAL_MS } from './analyze.component';
import { SessionService } from '../../services/session.service';
import { BASKET_STORAGE_KEY, BasketService } from '../../services/basket.service';
import { ProjectsService } from '../../services/projects.service';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { ABBA_FIXTURE } from './visualizations/abba-fixture';
import { FIXTURES } from './visualizations/fixtures';
// What `GET /tools/{tool}` serves for dev's `tool_param` rows; the API's test suite fails if
// this file is not what its catalog builds (`test_the_analyze_pages_fixture_is_what_the_api_describes`).
import * as TOOL_FORMS from './tool-forms.fixture.json';
import { MessageService } from 'primeng/api';

/** A signed-in session; analyses require one. Tests of the signed-out page set it to false. */
const sessionStub = {
  authenticated: true,
  get current() {
    return { loginAvailable: true, authenticated: this.authenticated };
  },
  refresh: () => undefined,
  signInUrl: () => '/api/sessions/login?next=%2Fnext%2Fanalyze',
  signOutUrl: () => '/api/sessions/logout',
};
const sessionProvider = { provide: SessionService, useValue: sessionStub };

/** `GET /tools/{tool}` -- not `/tools/runs/...` -- answered with the tool's form, else nothing. */
function toolForm(path: string): Observable<unknown> | undefined {
  const match = /^\/tools\/(?!runs\b)([a-z_]+)$/.exec(path);
  if (!match) {
    return undefined;
  }
  const forms = TOOL_FORMS as Record<string, unknown>;
  return of({ object: { parameters: forms[match[1]] ?? [] } });
}

/** The body `GET /tools/{tool}` answers with for this tool. */
function toolFormBody(tool: string): unknown {
  return { object: { parameters: (TOOL_FORMS as Record<string, unknown>)[tool] ?? [] } };
}

/** What `GET /tools` returns: every registered tool, runnable or not. */
const TOOL_LIST = {
  upset: { available: true, reason: null, caveat: null },
  hypergeometric: { available: true, reason: null, caveat: null },
  dbscan: { available: true, reason: null, caveat: null },
  combine: { available: true, reason: null, caveat: null },
  boolean_algebra: { available: true, reason: null, caveat: null },
  jaccard_clustering: { available: true, reason: null, caveat: null },
  jaccard_similarity: { available: true, reason: null, caveat: 'p-values need distributions' },
  triclique: { available: true, reason: null, caveat: null },
  mset: { available: false, reason: 'MSET needs the MSETcpp binary', caveat: null },
  phenome_map: { available: false, reason: 'PhenomeMap needs biclique', caveat: null },
};

/**
 * The bounds under test mirror `UpSetRequest` in `api/schemas/tools.py`: at least 2 and at
 * most 20 gene sets, dropping to 10 when empty combinations are expanded. The page must not
 * enable a run the API is known to reject.
 */

/**
 * Re-render after a test changed the component's state directly. The app runs without zone.js,
 * so -- as in the app's own code -- a change made outside a template event marks the component
 * for checking first; otherwise Angular skips the view and the dev-mode check reports the stale
 * binding.
 */
function refresh(fixture: ComponentFixture<unknown>): void {
  fixture.componentRef.changeDetectorRef.markForCheck();
  fixture.detectChanges();
}

describe('AnalyzeComponent', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let posted: { path: string; body: unknown }[];
  let toolsResponse: () => Observable<unknown>;

  /** A stub standing in for the real API client, since the component now fetches on init. */
  const apiStub = {
    get: (path: string) =>
      path === '/tools' ? toolsResponse() : (toolForm(path) ?? of({ object: {} })),
    post: (path: string, body: unknown) => {
      posted.push({ path, body });
      return of({ object: { tool: 'stub', geneset_ids: [], gene_counts: {}, result: {} } });
    },
  };
  const mockApiBaseServiceFactory = { create: () => apiStub } as unknown as ApiBaseServiceFactory;

  /** Distinct, valid ids -- the count is what matters here, not the values. */
  const ids = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => String(index + 1));

  beforeEach(async () => {
    posted = [];
    toolsResponse = () => of({ object: { tools: TOOL_LIST } });
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        { provide: ApiBaseServiceFactory, useValue: mockApiBaseServiceFactory },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('gene set count bounds', () => {
    it('cannot run below the lower bound', () => {
      component.genesetIdInput = ids(1);
      expect(component.canRun).toBe(false);
    });

    it('can run at the lower bound', () => {
      component.genesetIdInput = ids(2);
      expect(component.canRun).toBe(true);
      expect(component.limitViolation).toBeUndefined();
    });

    it('can run at the upper bound', () => {
      component.genesetIdInput = ids(20);
      expect(component.canRun).toBe(true);
      expect(component.limitViolation).toBeUndefined();
    });

    it('cannot run one past the upper bound', () => {
      component.genesetIdInput = ids(21);
      expect(component.canRun).toBe(false);
      expect(component.limitViolation).toContain('at most 20');
    });

    it('reports nothing while the user is still below two entries', () => {
      component.genesetIdInput = ids(1);
      expect(component.limitViolation).toBeUndefined();
    });
  });

  describe('include_zeros lowers the bound', () => {
    // UpSet-only: it is the tool that expands every combination, and the only one whose
    // endpoint takes the flag.
    beforeEach(() => {
      component.selectedTool = 'upset';
    });

    it('can run at the zero-expansion bound', () => {
      component.genesetIdInput = ids(10);
      component.includeZeros = true;
      expect(component.canRun).toBe(true);
    });

    it('cannot run one past it', () => {
      component.genesetIdInput = ids(11);
      component.includeZeros = true;
      expect(component.canRun).toBe(false);
      expect(component.limitViolation).toContain('limited to 10 gene sets');
    });

    it('allows the same count with the checkbox cleared', () => {
      component.genesetIdInput = ids(11);
      component.includeZeros = false;
      expect(component.canRun).toBe(true);
    });
  });

  describe('other run gates', () => {
    it('cannot run with an unparseable entry', () => {
      component.genesetIdInput = [...ids(2), 'abc'];
      expect(component.invalidEntries).toEqual(['abc']);
      expect(component.canRun).toBe(false);
    });

    it('cannot run a tool the API reports as unavailable', () => {
      component.genesetIdInput = ids(2);
      component.selectedTool = 'mset';
      expect(component.selectedToolReason).toContain('MSETcpp');
      expect(component.canRun).toBe(false);
    });

    it('cannot run while a run is in flight', () => {
      component.genesetIdInput = ids(2);
      component.running = true;
      expect(component.canRun).toBe(false);
    });
  });
});


describe('AnalyzeComponent tool list', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let toolsResponse: () => Observable<unknown>;
  let posted: { path: string; body: unknown }[];

  const apiStub = {
    get: (path: string) =>
      path === '/tools' ? toolsResponse() : (toolForm(path) ?? of({ object: {} })),
    post: (path: string, body: unknown) => {
      posted.push({ path, body });
      return of({ object: { tool: 'stub', geneset_ids: [], gene_counts: {}, result: {} } });
    },
  };

  const build = async () => {
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
  };

  beforeEach(() => {
    posted = [];
    toolsResponse = () => of({ object: { tools: TOOL_LIST } });
    TestBed.resetTestingModule();
  });

  it('lists every registered tool, not a hand-picked subset', async () => {
    await build();
    expect(component.tools).toHaveLength(10);
    // The four that used to be missing entirely.
    const names = component.tools.map((tool) => tool.value);
    expect(names).toContain('boolean_algebra');
    expect(names).toContain('combine');
    expect(names).toContain('jaccard_clustering');
    expect(names).toContain('jaccard_similarity');
  });

  it('marks the tools the API cannot run, with the reason', async () => {
    await build();
    const blocked = component.tools.filter((tool) => tool.disabledReason);
    expect(blocked.map((tool) => tool.value).sort()).toEqual(['mset', 'phenome_map']);
    expect(blocked[0].disabledReason).toBeTruthy();
  });

  it('describes every tool, for the tooltip in the picker', async () => {
    await build();
    for (const tool of component.tools) {
      expect(tool.description).toBeTruthy();
    }
  });

  it('names the ported tools as legacy did', async () => {
    await build();
    const label = (value: string) => component.tools.find((tool) => tool.value === value)?.label;
    expect(label('phenome_map')).toBe('HiSim Graph');
    expect(label('jaccard_clustering')).toBe('GeneSet Clustering');
    expect(label('triclique')).toBe('TricliqueViewer');
  });

  it('puts runnable tools before blocked ones', async () => {
    await build();
    const firstBlocked = component.tools.findIndex((tool) => !!tool.disabledReason);
    const lastRunnable = component.tools.reduce(
      (acc, tool, index) => (tool.disabledReason ? acc : index),
      -1,
    );
    expect(lastRunnable).toBeLessThan(firstBlocked);
  });

  it('selects a runnable tool by default', async () => {
    await build();
    expect(component.selectedToolReason).toBeUndefined();
  });

  it('surfaces a caveat for a tool that runs but qualifies its result', async () => {
    await build();
    component.selectedTool = 'jaccard_similarity';
    expect(component.selectedToolCaveat).toContain('distributions');
  });

  it('cannot run before the list has loaded', async () => {
    toolsResponse = () => new Observable(); // never emits
    await build();
    component.genesetIdInput = ['1', '2'];
    expect(component.toolsLoading).toBe(true);
    expect(component.canRun).toBe(false);
  });

  it('reports a failure to load the list instead of silently offering nothing', async () => {
    toolsResponse = () => throwError(() => ({ status: 500 }));
    await build();
    expect(component.toolsError).toBeTruthy();
    expect(component.canRun).toBe(false);
  });

  it('sends UpSet to its own endpoint and others to the generic one', async () => {
    await build();
    component.genesetIdInput = ['1', '2'];

    component.selectedTool = 'upset';
    component.run();
    expect(posted.at(-1)?.path).toBe('/tools/upset');

    component.selectedTool = 'dbscan';
    component.run();
    expect(posted.at(-1)?.path).toBe('/tools/dbscan');
  });

  it('runs Triclique only with a gene set in each group, and sends group B', async () => {
    await build();
    component.genesetIdInput = ['1', '2', '3'];
    component.selectedTool = 'triclique';
    expect(component.tricliqueProblem).toContain('group B');
    expect(component.canRun).toBe(false);

    component.toggleGroupB(3);
    expect(component.tricliqueGroupA).toEqual([1, 2]);
    expect(component.canRun).toBe(true);
    component.run();
    expect(posted.at(-1)?.path).toBe('/tools/triclique');
    expect((posted.at(-1)?.body as { parameters: Record<string, unknown> }).parameters).toEqual(
      expect.objectContaining({ group_b: [3], include_homology: true }),
    );
  });
});

/**
 * Each tool's options, with legacy's defaults from `odestatic.tool_param`, and the exact
 * body each sends. Defaults are sent explicitly because legacy's are not always the API's.
 */
describe('AnalyzeComponent tool options', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let posted: { path: string; body: unknown }[];
  /** Each `GET /tools/{tool}` the page made, in order. */
  let formRequests: string[];
  /** Whether `GET /tools/{tool}` fails. */
  let failForms: boolean;
  /** Forms whose answer the test releases itself, by path. */
  let heldForms: Map<string, Subject<unknown>>;

  const formRequested = (path: string): Observable<unknown> | undefined => {
    const form = toolForm(path);
    if (form) {
      formRequests.push(path);
      const held = heldForms.get(path);
      if (held) {
        return held;
      }
      if (failForms) {
        return throwError(() => ({ status: 500, error: { detail: 'Database unavailable.' } }));
      }
    }
    return form;
  };

  const apiStub = {
    get: (path: string) =>
      path === '/tools'
        ? of({
            object: {
              // Every tool runnable here: the options are under test, not availability.
              tools: Object.fromEntries(
                Object.keys(TOOL_LIST).map((key) => [key, { available: true }]),
              ),
            },
          })
        : (formRequested(path) ?? of({ object: {} })),
    post: (path: string, body: unknown) => {
      posted.push({ path, body });
      return of({ object: { tool: 'stub', geneset_ids: [], gene_counts: {}, result: {} } });
    },
  };

  beforeEach(async () => {
    posted = [];
    formRequests = [];
    failForms = false;
    heldForms = new Map();
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
    component.genesetIdInput = ['1', '2'];
  });

  /** Select a tool, render, and return the page. */
  const choose = async (tool: string): Promise<HTMLElement> => {
    component.selectedTool = tool;
    // Triclique runs only with two groups; the rest ignore the mark.
    component.tricliqueMarked = [2];
    refresh(fixture);
    await fixture.whenStable();
    refresh(fixture);
    return fixture.nativeElement as HTMLElement;
  };

  const runAndRead = () => {
    component.run();
    return posted.at(-1)!;
  };

  it.each([
    ['upset', '/tools/upset', { geneset_ids: [1, 2], include_homology: true, include_zeros: false, threshold: 'none' }],
    [
      'jaccard_similarity',
      '/tools/jaccard_similarity',
      {
        geneset_ids: [1, 2],
        parameters: { include_homology: true, pairwise_deletion: false, p_value_threshold: 1.0, threshold: 'none' },
      },
    ],
    [
      'jaccard_clustering',
      '/tools/jaccard_clustering',
      { geneset_ids: [1, 2], parameters: { include_homology: true, method: 'ward', threshold: 'none' } },
    ],
    [
      'hypergeometric',
      '/tools/hypergeometric',
      { geneset_ids: [1, 2], parameters: { include_homology: true, pairwise_deletion: false, threshold: 'none' } },
    ],
    ['combine', '/tools/combine', { geneset_ids: [1, 2], parameters: { include_homology: true, threshold: 'none' } }],
    [
      'boolean_algebra',
      '/tools/boolean_algebra',
      { geneset_ids: [1, 2], parameters: { relation: 'union', threshold: 'none' } },
    ],
    [
      'dbscan',
      '/tools/dbscan',
      { geneset_ids: [1, 2], parameters: { include_homology: true, epsilon: 1, min_points: 1, threshold: 'none' } },
    ],
    ['mset', '/tools/mset', { geneset_ids: [1, 2], parameters: { number_of_samples: 5000, threshold: 'none' } }],
    [
      'phenome_map',
      '/tools/phenome_map',
      {
        geneset_ids: [1, 2],
        parameters: {
          include_homology: true,
          disable_bootstrap: false,
          use_fdr: false,
          p_value_threshold: 1.0,
          min_genes: 1,
          max_level: 40,
          emphasis_genes: [],
          threshold: 'none',
        },
      },
    ],
  ])('%s sends legacy\'s defaults', async (tool, path, body) => {
    await choose(tool);
    const sent = runAndRead();
    expect(sent.path).toBe(path);
    expect(sent.body).toEqual(body);
  });

  it('JaccardSimilarity sends a changed pairwise deletion and p-value from the form', async () => {
    const page = await choose('jaccard_similarity');
    const pairwise = page.querySelector<HTMLInputElement>('#option-pairwise_deletion')!;
    pairwise.click();
    const threshold = page.querySelector<HTMLSelectElement>('#option-p_value_threshold')!;
    // The choices are legacy's, labels as written, with its default (1.0) its list leaves out.
    expect(Array.from(threshold.options).map((option) => option.textContent?.trim())).toEqual([
      '1.0',
      '0.5',
      '0.10',
      '0.05',
      '0.01',
      '0',
    ]);
    threshold.selectedIndex = 3;
    threshold.dispatchEvent(new Event('input'));
    refresh(fixture);

    expect(runAndRead().body).toEqual({
      geneset_ids: [1, 2],
      parameters: { include_homology: true, pairwise_deletion: true, p_value_threshold: 0.05, threshold: 'none' },
    });
  });

  it('Homology can be excluded, and the radio group is labelled', async () => {
    const page = await choose('combine');
    const legend = page.querySelector('.tool-options fieldset legend');
    expect(legend?.textContent).toContain('Homology');
    const excluded = page.querySelector<HTMLInputElement>('#option-include_homology-1')!;
    expect(page.querySelector(`label[for="${excluded.id}"]`)?.textContent).toBe('Excluded');
    excluded.click();
    refresh(fixture);
    expect(runAndRead().body).toEqual({
      geneset_ids: [1, 2],
      parameters: { include_homology: false, threshold: 'none' },
    });
  });

  it('JaccardClustering sends the method in lower case', async () => {
    const page = await choose('jaccard_clustering');
    const method = page.querySelector<HTMLSelectElement>('#option-method')!;
    expect(Array.from(method.options).map((option) => option.textContent?.trim())).toEqual([
      'Ward',
      'Single',
      'Centroid',
      'McQuitty',
      'Average',
      'Complete',
    ]);
    method.selectedIndex = 4;
    method.dispatchEvent(new Event('input'));
    refresh(fixture);
    expect(runAndRead().body).toMatchObject({ parameters: { method: 'average' } });
  });

  it('BooleanAlgebra shows "at least N" only for an intersection, and sends it then', async () => {
    let page = await choose('boolean_algebra');
    expect(page.querySelector('#option-at_least')).toBeNull();

    page.querySelector<HTMLInputElement>('#option-relation-1')!.click(); // Intersection
    refresh(fixture);
    await fixture.whenStable();
    refresh(fixture);
    page = fixture.nativeElement;
    const atLeast = page.querySelector<HTMLInputElement>('#option-at_least');
    expect(atLeast).not.toBeNull();
    expect(atLeast!.getAttribute('aria-describedby')).toBe('option-at_least-help');

    component.optionValues['at_least'] = 3;
    expect(runAndRead().body).toEqual({
      geneset_ids: [1, 2],
      parameters: { relation: 'intersection', at_least: 3, threshold: 'none' },
    });
  });

  it('labels the symmetric difference as legacy does, sending "except"', async () => {
    const page = await choose('boolean_algebra');
    const except = page.querySelector<HTMLInputElement>('#option-relation-2')!;
    expect(page.querySelector(`label[for="${except.id}"]`)?.textContent).toBe(
      'Symmetric difference',
    );
    except.click();
    refresh(fixture);
    expect(runAndRead().body).toMatchObject({ parameters: { relation: 'except' } });
  });

  it('MSET sends the chosen number of trials', async () => {
    const page = await choose('mset');
    const trials = page.querySelector<HTMLSelectElement>('#option-number_of_samples')!;
    trials.selectedIndex = 1;
    trials.dispatchEvent(new Event('input'));
    refresh(fixture);
    expect(runAndRead().body).toEqual({
      geneset_ids: [1, 2],
      parameters: { number_of_samples: 10000, threshold: 'none' },
    });
  });

  it('does not offer PhenomeMap options the v3 tool cannot honour', async () => {
    const page = await choose('phenome_map');
    const text = page.textContent ?? '';
    expect(text).not.toContain('Permutation');
    expect(text).not.toContain('Max in node');
    // A default that is not the first choice is the one shown selected.
    const maxLevel = page.querySelector<HTMLSelectElement>('#option-max_level')!;
    expect(maxLevel.options[maxLevel.selectedIndex].textContent?.trim()).toBe('40');
  });

  it('resets the options to their defaults when the tool changes', async () => {
    await choose('dbscan');
    component.optionValues['epsilon'] = 4;
    component.optionValues['include_homology'] = false;
    await choose('combine');
    await choose('dbscan');
    expect(component.optionValues).toEqual({ include_homology: true, epsilon: 1, min_points: 1 });
  });

  it('cannot run with a blank or zero DBSCAN option, and says why', async () => {
    await choose('dbscan');
    component.optionValues['epsilon'] = 0;
    refresh(fixture);
    expect(component.canRun).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Epsilon must be a whole number of at least 1');

    component.optionValues['epsilon'] = null as unknown as number; // a cleared number input
    expect(component.canRun).toBe(false);

    component.optionValues['epsilon'] = 2;
    expect(component.canRun).toBe(true);
  });

  it("builds each tool's form from GET /tools/{tool}, once per tool", async () => {
    await choose('dbscan');
    await choose('combine');
    await choose('dbscan');
    expect(formRequests).toEqual(['/tools/upset', '/tools/dbscan', '/tools/combine']);
    expect(component.visibleOptions.map((option) => option.label)).toEqual([
      'Homology',
      'Epsilon',
      'Minimum points',
    ]);
  });

  it('can run a tool whose form arrived while another was selected (review on PR #48)', async () => {
    // UpSet is loaded; DBSCAN is chosen, then UpSet again before DBSCAN's form arrives.
    const dbscanForm = new Subject<unknown>();
    heldForms.set('/tools/dbscan', dbscanForm);
    await choose('dbscan');
    expect(component.optionsLoading).toBe(true);
    await choose('upset');
    expect(component.optionsLoading).toBe(false);
    dbscanForm.next(toolFormBody('dbscan'));
    dbscanForm.complete();

    await choose('dbscan');
    expect(component.optionsLoading).toBe(false);
    expect(component.visibleOptions.map((option) => option.key)).toContain('epsilon');
    expect(formRequests.filter((path) => path === '/tools/dbscan')).toHaveLength(1);
  });

  it('does not ask twice for a form already on its way', async () => {
    const dbscanForm = new Subject<unknown>();
    heldForms.set('/tools/dbscan', dbscanForm);
    await choose('dbscan');
    await choose('upset');
    await choose('dbscan');
    expect(formRequests.filter((path) => path === '/tools/dbscan')).toHaveLength(1);
    expect(component.optionsLoading).toBe(true);
    dbscanForm.next(toolFormBody('dbscan'));
    dbscanForm.complete();
    refresh(fixture);
    expect(component.optionsLoading).toBe(false);
    expect(component.visibleOptions.map((option) => option.key)).toContain('epsilon');
  });

  it('cannot run without the tool\'s form, and says why', async () => {
    failForms = true;
    const page = await choose('dbscan');
    expect(component.canRun).toBe(false);
    expect(page.querySelector('.options-error')?.textContent).toContain(
      'The DBSCAN options could not be loaded',
    );
    expect(page.querySelector('.tool-options')).toBeNull();
  });

  it("GeneSet Graph's minimum degree offers Auto, and sends it as legacy's word", async () => {
    const page = await choose('geneset_graph');
    const degree = page.querySelector<HTMLSelectElement>('#option-min_degree')!;
    expect(degree.options[0].textContent?.trim()).toBe('Auto');
    expect(degree.options[degree.selectedIndex].textContent?.trim()).toBe('1');
    degree.selectedIndex = 0;
    degree.dispatchEvent(new Event('input'));
    refresh(fixture);
    expect(runAndRead().body).toMatchObject({ parameters: { min_degree: 'auto' } });
  });

  it('sends the emphasis genes typed for GeneSet Graph as a list', async () => {
    const page = await choose('geneset_graph');
    const genes = page.querySelector<HTMLTextAreaElement>('#option-emphasis_genes')!;
    expect(page.querySelector(`label[for="${genes.id}"]`)?.textContent).toBe('Emphasis genes');
    expect(genes.getAttribute('aria-describedby')).toBe('option-emphasis_genes-help');
    component.optionValues['emphasis_genes'] = 'Drd2, th\nComt drd2';
    expect(runAndRead().body).toMatchObject({
      parameters: { emphasis_genes: ['Drd2', 'th', 'Comt'] },
    });
  });

  it('keeps the emphasis genes for the next tool that takes them, and only for those', async () => {
    await choose('geneset_graph');
    component.optionValues['emphasis_genes'] = 'Drd2 Th';
    await choose('dbscan');
    expect(component.optionValues).not.toHaveProperty('emphasis_genes');
    expect((runAndRead().body as { parameters: object }).parameters).not.toHaveProperty(
      'emphasis_genes',
    );
    await choose('phenome_map');
    expect(runAndRead().body).toMatchObject({ parameters: { emphasis_genes: ['Drd2', 'Th'] } });
  });

  /** The threshold part of a request, wherever the tool's endpoint puts its options. */
  const sentThresholds = (tool: string) => {
    const body = runAndRead().body as Record<string, unknown> & { parameters?: Record<string, unknown> };
    // UpSet's endpoint takes its options at the top level; the others under `parameters`.
    const options = tool === 'upset' ? body : (body.parameters ?? {});
    return Object.fromEntries(
      Object.entries(options).filter(([key]) =>
        ['threshold', 'p_value', 'q_value', 'correlation_low', 'correlation_high', 'effect_low', 'effect_high'].includes(key),
      ),
    );
  };

  it.each(Object.keys(TOOL_LIST))("%s runs on all genes unless a threshold is chosen", async (tool) => {
    const page = await choose(tool);
    expect(page.querySelector('.run-thresholds legend')?.textContent).toBe('Gene set thresholds');
    const all = page.querySelector<HTMLInputElement>('#threshold-none')!;
    expect(all.checked).toBe(true);
    expect(page.querySelector('label[for="threshold-none"]')?.textContent).toBe('All genes');
    expect(sentThresholds(tool)).toEqual({ threshold: 'none' });
  });

  it.each(Object.keys(TOOL_LIST))("%s takes the uploader's thresholds in one click", async (tool) => {
    const page = await choose(tool);
    page.querySelector<HTMLInputElement>('#threshold-uploader')!.click();
    refresh(fixture);
    expect(sentThresholds(tool)).toEqual({ threshold: 'uploader' });
  });

  it('takes custom cutoffs, sending only those given, and refuses an empty or inverted choice', async () => {
    const page = await choose('hypergeometric');
    page.querySelector<HTMLInputElement>('#threshold-custom')!.click();
    refresh(fixture);
    await fixture.whenStable();
    refresh(fixture);
    expect(page.querySelector('#cutoff-p')).not.toBeNull();
    expect(component.canRun).toBe(false);
    expect(page.querySelector('.threshold-problem')?.textContent).toContain('at least one cutoff');

    component.runThresholds.pValue = 0.01;
    component.runThresholds.correlationLow = 0.9;
    component.runThresholds.correlationHigh = 0.1;
    expect(component.canRun).toBe(false);
    expect(component.thresholdProblem).toContain('correlation');

    component.runThresholds.correlationHigh = 1;
    expect(component.canRun).toBe(true);
    expect(sentThresholds('hypergeometric')).toEqual({
      threshold: 'custom',
      p_value: 0.01,
      correlation_low: 0.9,
      correlation_high: 1,
    });
  });

  it('keeps the threshold choice when the tool changes: it is the run\'s, not the tool\'s', async () => {
    await choose('dbscan');
    component.runThresholds = { ...component.runThresholds, mode: 'uploader' };
    await choose('combine');
    expect(component.runThresholds.mode).toBe('uploader');
    expect(runAndRead().body).toMatchObject({ parameters: { threshold: 'uploader' } });
  });
});

/**
 * A run AsyncTask has not finished within the API's wait comes back as 202 with a run id.
 * The page must poll it, not treat that body as a completed, empty result.
 */
describe('AnalyzeComponent pending runs', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let postBody: unknown;
  let pollResponses: unknown[];
  let polled: string[];

  const PENDING = {
    tool: 'dbscan',
    geneset_ids: [1, 2],
    gene_counts: { '1': 3, '2': 4 },
    caveat: null,
    run_id: 42,
    status: 'running',
  };

  const apiStub = {
    get: (path: string) => {
      if (path === '/tools') {
        return of({ object: { tools: TOOL_LIST } });
      }
      const form = toolForm(path);
      if (form) {
        return form;
      }
      polled.push(path);
      return of({ object: pollResponses.shift() });
    },
    post: () => of({ object: postBody }),
  };

  beforeEach(async () => {
    polled = [];
    pollResponses = [];
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
    component.genesetIdInput = ['1', '2'];
    jest.useFakeTimers();
  });

  afterEach(() => {
    component.ngOnDestroy();
    jest.useRealTimers();
  });

  it('polls a pending ABBA search to its result page', () => {
    postBody = { tool: 'abba', geneset_ids: [], gene_counts: {}, caveat: null, run_id: 43, status: 'running' };
    pollResponses = [{ run_id: 43, status: 'completed', result: ABBA_FIXTURE }];
    component.selectedTool = 'abba';
    component.abbaGenesText = 'Drd2';

    component.run();
    expect(component.pendingRunId).toBe(43);
    expect(component.abbaResult).toBeUndefined();

    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);
    expect(polled).toEqual(['/tools/runs/43']);
    expect(component.running).toBe(false);
    expect(component.abbaResult).toBe(ABBA_FIXTURE);
    expect(component.abbaRanAt).toBeInstanceOf(Date);
    expect(component.genericResult).toBeUndefined();
  });

  it('polls a pending run through a running poll to its result', () => {
    postBody = PENDING;
    pollResponses = [
      { run_id: 42, status: 'running', result: null },
      { run_id: 42, status: 'completed', result: { clusters: [], ran: true } },
    ];
    component.selectedTool = 'dbscan';

    component.run();
    // Accepted, not finished: still running, nothing rendered as a result yet.
    expect(component.running).toBe(true);
    expect(component.pendingRunId).toBe(42);
    expect(component.genericResult).toBeUndefined();

    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);
    expect(polled).toEqual(['/tools/runs/42']);
    expect(component.running).toBe(true);

    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);
    expect(polled).toHaveLength(2);
    expect(component.running).toBe(false);
    expect(component.pendingRunId).toBeUndefined();
    expect(component.genericResult).toEqual({
      tool: 'dbscan',
      geneset_ids: [1, 2],
      gene_counts: { '1': 3, '2': 4 },
      caveat: null,
      result: { clusters: [], ran: true },
      run_id: 42,
    });
    // Kept for Download and Rerun once the run finishes (G3-840).
    expect([component.runId, component.runTool]).toEqual([42, 'dbscan']);

    // Finished means finished: no further polls.
    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS * 3);
    expect(polled).toHaveLength(2);
  });

  it('rebuilds the UpSet result from the raw tool output', () => {
    postBody = { ...PENDING, tool: 'upset' };
    pollResponses = [
      {
        run_id: 42,
        status: 'completed',
        result: { intersections: [{ genesets: ['1', '2'], size: 2 }] },
      },
    ];
    component.selectedTool = 'upset';

    component.run();
    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);

    expect(component.result).toEqual({
      tool: 'UpSet',
      geneset_ids: [1, 2],
      gene_counts: { '1': 3, '2': 4 },
      intersections: [{ geneset_ids: ['1', '2'], size: 2 }],
      run_id: 42,
    });
  });

  it('reports a run that stops without completing as an error', () => {
    postBody = PENDING;
    pollResponses = [{ run_id: 42, status: 'failed', workflow_id: 'ats:GeneWeaverTools:x' }];
    component.selectedTool = 'dbscan';

    component.run();
    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);

    expect(component.running).toBe(false);
    expect(component.genericResult).toBeUndefined();
    expect(component.errorMessage).toContain('ended failed');
    expect(component.errorMessage).toContain('ats:GeneWeaverTools:x');
  });

  it('stops polling when cleared', () => {
    postBody = PENDING;
    pollResponses = [{ run_id: 42, status: 'running' }];
    component.selectedTool = 'dbscan';

    component.run();
    component.clear();
    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS * 3);

    expect(polled).toHaveLength(0);
    expect(component.running).toBe(false);
  });

  it('does not mistake a completed result that carries a run id for a pending one', () => {
    postBody = {
      tool: 'dbscan',
      geneset_ids: [1, 2],
      gene_counts: {},
      run_id: 42,
      executed_by: 'asynctask',
      result: { ran: true },
    };
    component.selectedTool = 'dbscan';

    component.run();

    expect(component.running).toBe(false);
    expect(component.pendingRunId).toBeUndefined();
    expect(component.genericResult?.result).toEqual({ ran: true });
  });

  it('carries the threshold choice of a pending run through to its result', () => {
    postBody = { ...PENDING, thresholds: { threshold: 'custom', p_value: 0.01 } };
    pollResponses = [{ run_id: 42, status: 'completed', result: { clusters: [], ran: true } }];
    component.selectedTool = 'dbscan';

    component.run();
    jest.advanceTimersByTime(RUN_POLL_INTERVAL_MS);
    expect(component.genericResult?.thresholds).toEqual({ threshold: 'custom', p_value: 0.01 });
  });

  it.each([
    [{ threshold: 'none' }, 'all genes in each gene set'],
    [undefined, 'all genes in each gene set'],
    [{ threshold: 'uploader' }, "each gene set's uploader threshold"],
    [{ threshold: 'custom', p_value: 0.01, effect_low: -2 }, 'custom thresholds -- p-value ≤ 0.01; effect at least -2'],
  ])('every result says which genes it counted: %o', (thresholds, text) => {
    postBody = {
      tool: 'combine',
      geneset_ids: FIXTURES.combine.geneset_ids,
      gene_counts: {},
      thresholds,
      result: FIXTURES.combine,
    };
    component.selectedTool = 'combine';

    component.run();
    refresh(fixture);
    expect((fixture.nativeElement as HTMLElement).querySelector('.thresholds-used')?.textContent).toContain(text);
  });
});

describe('AnalyzeComponent signed out', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;

  const apiStub = {
    get: () => of({ object: { tools: TOOL_LIST } }),
    post: () => of({ object: {} }),
  };

  beforeEach(async () => {
    sessionStub.authenticated = false;
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
  });

  afterEach(() => {
    sessionStub.authenticated = true;
  });

  it('cannot run an analysis', () => {
    component.genesetIdInput = ['1', '2'];
    expect(component.canRun).toBe(false);
  });

  it('says why, with a way to sign in that returns here', () => {
    refresh(fixture);
    const notice: HTMLElement = fixture.nativeElement.querySelector('.sign-in-required');
    expect(notice.textContent).toContain('requires signing in');
    expect(notice.querySelector('a')?.getAttribute('href')).toBe(
      '/api/sessions/login?next=%2Fnext%2Fanalyze',
    );
  });
});

/** `POST /tools/abba` once the search has finished: every tool run's envelope. */
function completed(result: unknown) {
  return {
    tool: 'abba',
    geneset_ids: [],
    gene_counts: {},
    caveat: null,
    executed_by: 'asynctask',
    run_id: 11,
    result,
  };
}

describe('AnalyzeComponent ABBA gene search', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let posted: { path: string; body: unknown }[];
  let answer: () => Observable<unknown>;

  const apiStub = {
    get: () =>
      of({ object: { tools: { ...TOOL_LIST, abba: { available: true, reason: null, caveat: null } } } }),
    post: (path: string, body: unknown) => {
      posted.push({ path, body });
      return answer();
    },
  };

  beforeEach(async () => {
    posted = [];
    answer = () => of({ object: completed(ABBA_FIXTURE) });
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
    // Let the tool picker settle on its default before choosing ABBA, or its pending model
    // write lands afterwards and selects UpSet again.
    await fixture.whenStable();
    component.selectedTool = 'abba';
    refresh(fixture);
    await fixture.whenStable();
  });

  const host = () => fixture.nativeElement as HTMLElement;

  it('is in the tool picker, by its legacy name', () => {
    expect(component.toolOptions.find((tool) => tool.value === 'abba')?.label).toBe('ABBA gene search');
  });

  it('cannot run with neither seed genes nor gene sets', () => {
    expect(component.canRun).toBe(false);
    expect(component.abbaProblem).toBeUndefined(); // Not an error: nothing entered yet.
  });

  it('runs with seed genes alone -- no gene sets needed', () => {
    component.abbaGenesText = 'Drd2, Drd1';
    expect(component.canRun).toBe(true);
  });

  it('runs with a single gene set alone', () => {
    component.genesetIdInput = ['167180'];
    expect(component.canRun).toBe(true);
  });

  it("posts legacy's defaults: homology, Auto thresholds, tiers 1-3, every species", () => {
    component.abbaGenesText = 'Drd2\nDrd1\ndrd2';
    component.run();
    expect(posted).toEqual([
      {
        path: '/tools/abba',
        body: {
          genes: ['Drd2', 'Drd1'],
          geneset_ids: [],
          include_homology: true,
          min_genes: null,
          min_genesets: null,
          tiers: [1, 2, 3],
          species_ids: null,
          threshold: 'none',
        },
      },
    ]);
  });

  it('drops a minimum the seed genes no longer offer, rather than sending it hidden', () => {
    component.abbaGenesText = 'Drd2 Drd1 Th';
    refresh(fixture);
    const el = host();
    const minGenes = el.querySelector<HTMLSelectElement>('#abbaMinGenes')!;
    minGenes.selectedIndex = 3;
    minGenes.dispatchEvent(new Event('input'));
    expect(component.abbaOptions.minGenes).toBe(3);

    const genes = el.querySelector<HTMLTextAreaElement>('#abbaGenes')!;
    genes.value = 'Drd2 Drd1';
    genes.dispatchEvent(new Event('input'));
    // 2 is still offered, so the choice of 3 is not; the select shows Auto, and so does the request.
    expect(component.abbaOptions.minGenes).toBeNull();
    component.run();
    expect((posted[0].body as { min_genes: unknown }).min_genes).toBeNull();
  });

  it('keeps a minimum the seed genes still offer', () => {
    component.abbaGenesText = 'Drd2 Drd1 Th';
    refresh(fixture);
    const el = host();
    const minGenes = el.querySelector<HTMLSelectElement>('#abbaMinGenes')!;
    minGenes.selectedIndex = 2;
    minGenes.dispatchEvent(new Event('input'));
    const genes = el.querySelector<HTMLTextAreaElement>('#abbaGenes')!;
    genes.value = 'Drd2 Drd1';
    genes.dispatchEvent(new Event('input'));
    expect(component.abbaOptions.minGenes).toBe(2);
  });

  it('posts the options as changed in the form', () => {
    component.abbaGenesText = 'Drd2 Drd1 Th';
    component.genesetIdInput = ['167180'];
    refresh(fixture);
    const el = host();
    el.querySelector<HTMLInputElement>('#abbaHomology')!.click();
    const minGenes = el.querySelector<HTMLSelectElement>('#abbaMinGenes')!;
    // Auto, then 1-3: one per seed gene typed, as legacy offered.
    expect(minGenes.options).toHaveLength(4);
    minGenes.selectedIndex = 2;
    minGenes.dispatchEvent(new Event('input'));
    const minGenesets = el.querySelector<HTMLSelectElement>('#abbaMinGenesets')!;
    expect(minGenesets.options).toHaveLength(51);
    minGenesets.selectedIndex = 5;
    minGenesets.dispatchEvent(new Event('input'));
    el.querySelector<HTMLInputElement>('#abbaTier1')!.click();
    el.querySelector<HTMLInputElement>('#abbaTier4')!.click();
    el.querySelector<HTMLInputElement>('#abbaRestrict')!.click();
    refresh(fixture);
    el.querySelector<HTMLInputElement>('#abbaSpecies2')!.click();
    el.querySelector<HTMLInputElement>('#abbaSpecies1')!.click();
    el.querySelector<HTMLInputElement>('#threshold-uploader')!.click();
    component.run();
    expect(posted[0].body).toEqual({
      genes: ['Drd2', 'Drd1', 'Th'],
      geneset_ids: [167180],
      threshold: 'uploader',
      include_homology: false,
      min_genes: 2,
      min_genesets: 5,
      tiers: [2, 3, 4],
      species_ids: [1, 2],
    });
  });

  it('needs at least one curation tier', () => {
    component.abbaGenesText = 'Drd2';
    component.abbaOptions.tiers = [];
    expect(component.canRun).toBe(false);
    expect(component.abbaProblem).toBe('Choose at least one curation tier.');
  });

  it('needs a species when restricting to species, and shows the list only then', () => {
    component.abbaGenesText = 'Drd2';
    refresh(fixture);
    expect(host().querySelector('#abbaSpecies1')).toBeNull();
    component.abbaOptions.restrictSpecies = true;
    refresh(fixture);
    expect(host().querySelector('#abbaSpecies1')).not.toBeNull();
    expect(component.canRun).toBe(false);
    expect(component.abbaProblem).toContain('at least one species');
  });

  it('allows one gene set, and refuses more than twenty', () => {
    component.genesetIdInput = Array.from({ length: 21 }, (_, i) => String(i + 1));
    expect(component.canRun).toBe(false);
    expect(component.abbaProblem).toContain('at most 20');
    expect(component.limitViolation).toBeUndefined();
  });

  it('says a search can take a while, then shows the result', () => {
    component.abbaGenesText = 'Drd2';
    let finish!: (value: unknown) => void;
    answer = () => new Observable((subscriber) => {
      finish = (value) => {
        subscriber.next(value);
        subscriber.complete();
      };
    });
    component.run();
    refresh(fixture);
    expect(host().textContent).toContain('can take up to a minute');
    finish({ object: completed(ABBA_FIXTURE) });
    refresh(fixture);
    expect(component.abbaResult).toBe(ABBA_FIXTURE);
    expect(component.abbaRanAt).toBeInstanceOf(Date);
    expect(host().querySelector('app-abba-result')).not.toBeNull();
    expect(host().textContent).toContain('Highly connected gene sets');
  });

  it('explains a busy server', () => {
    component.abbaGenesText = 'Drd2';
    answer = () => throwError(() => ({ status: 503, error: {} }));
    component.run();
    expect(component.errorMessage).toBe('The server is busy with other searches. Try again in a minute.');
    expect(component.running).toBe(false);
  });

  it('hands gene sets picked in the result back to the form, for another tool', () => {
    component.useGenesets([282317, 259156]);
    expect(component.genesetIdInput).toEqual(['282317', '259156']);
    expect(component.selectedTool).toBe('upset');
  });

  it('resets its options on returning to it from another tool', () => {
    component.abbaOptions.tiers = [5];
    component.selectedTool = 'upset';
    component.selectedTool = 'abba';
    expect(component.abbaOptions.tiers).toEqual([1, 2, 3]);
  });
});


describe('AnalyzeComponent stored runs (G3-840)', () => {
  let component: AnalyzeComponent;
  let fixture: ComponentFixture<AnalyzeComponent>;
  let requests: { method: string; path: string }[];
  let gets: Record<string, () => Observable<unknown>>;
  let postBody: () => Observable<unknown>;

  const apiStub = {
    get: (path: string) => {
      const form = toolForm(path);
      if (form) {
        return form;
      }
      requests.push({ method: 'GET', path });
      if (path === '/tools') {
        return of({ object: { tools: TOOL_LIST } });
      }
      return gets[path]?.() ?? throwError(() => ({ status: 404 }));
    },
    post: (path: string) => {
      requests.push({ method: 'POST', path });
      return postBody();
    },
  };

  async function create(runParam?: string): Promise<void> {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        sessionProvider,
        // The Share dialog's toasts (G3-845).
        MessageService,
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(runParam ? { run: runParam } : {}) } },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
    await fixture.whenStable();
  }

  const host = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    requests = [];
    gets = {};
    postBody = () => of({ object: undefined });
  });

  const DBSCAN_DONE = {
    tool: 'dbscan',
    geneset_ids: [1, 2],
    gene_counts: { '1': 3, '2': 4 },
    caveat: null,
    result: { clusters: [], ran: true },
    run_id: 42,
  };

  it("keeps a finished run's id and offers Download and Rerun beside its result", async () => {
    postBody = () => of({ object: DBSCAN_DONE });
    await create();
    component.genesetIdInput = ['1', '2'];
    component.selectedTool = 'dbscan';

    component.run();
    refresh(fixture);

    expect([component.runId, component.runTool]).toEqual([42, 'dbscan']);
    const actions = host().querySelector('app-run-actions');
    expect(actions?.textContent).toContain('Download');
    expect(actions?.textContent).toContain('Rerun');
    expect(actions?.textContent).toContain('Run 42');
  });

  it('offers no run actions for a run that executed in-process', async () => {
    postBody = () => of({ object: { ...DBSCAN_DONE, run_id: null } });
    await create();
    component.genesetIdInput = ['1', '2'];
    component.selectedTool = 'dbscan';

    component.run();
    refresh(fixture);

    expect(component.runId).toBeUndefined();
    expect(host().querySelector('app-run-actions')).toBeNull();
  });

  it("keeps UpSet's run id from its typed result", async () => {
    postBody = () =>
      of({
        object: {
          tool: 'UpSet',
          geneset_ids: [1, 2],
          gene_counts: { '1': 3, '2': 4 },
          intersections: [{ geneset_ids: ['1', '2'], size: 2 }],
          run_id: 9,
        },
      });
    await create();
    component.genesetIdInput = ['1', '2'];
    component.selectedTool = 'upset';

    component.run();

    expect([component.runId, component.runTool]).toEqual([9, 'upset']);
  });

  it('reruns the result on show and shows the new run', async () => {
    await create();
    component.runId = 42;
    component.runTool = 'upset';
    // A rerun answers in the generic shape, UpSet included.
    postBody = () =>
      of({
        object: {
          tool: 'upset',
          geneset_ids: [1, 2],
          gene_counts: {},
          result: { intersections: [{ genesets: ['1', '2'], size: 2 }, { genesets: ['1'], size: 1 }] },
          run_id: 43,
          rerun_of: 42,
        },
      });

    component.rerunCurrent();

    expect(requests).toContainEqual({ method: 'POST', path: '/tools/runs/42/rerun' });
    expect(component.runId).toBe(43);
    expect(component.running).toBe(false);
    // Gene counts rebuilt from the exclusive intersections.
    expect(component.result?.gene_counts).toEqual({ '1': 3, '2': 2 });
  });

  it('explains a rerun the API refuses', async () => {
    await create();
    component.runId = 42;
    component.runTool = 'dbscan';
    postBody = () => throwError(() => ({ status: 403, error: { detail: 'Not authorised for GS5.' } }));

    component.rerunCurrent();

    expect(component.running).toBe(false);
    expect(component.rerunning).toBe(false);
    expect(component.errorMessage).toContain('Not authorised for GS5.');
    expect(component.errorMessage).toContain('cannot be shown or rerun');
  });

  it('opens a stored run from ?run=, drawing its result', async () => {
    gets['/tools/runs/7'] = () =>
      of({
        object: {
          run_id: 7,
          tool: 'upset',
          geneset_ids: [1, 2],
          status: 'completed',
          stalled: false,
          problem: null,
          created: '2026-11-25T10:00:00',
          can_rerun: true,
          withheld_genesets: 0,
          result: { intersections: [{ genesets: ['2'], size: 5 }] },
        },
      });

    await create('7');

    expect(requests).toContainEqual({ method: 'GET', path: '/tools/runs/7' });
    expect(component.runId).toBe(7);
    expect(component.result?.gene_counts).toEqual({ '1': 0, '2': 5 });
    expect(component.running).toBe(false);
  });

  it('says who shared an opened run that is not the user\'s, and offers no Share', async () => {
    gets['/tools/runs/11'] = () =>
      of({
        object: {
          run_id: 11,
          tool: 'upset',
          geneset_ids: [1, 2],
          status: 'completed',
          can_rerun: true,
          is_owner: false,
          shared_by: 'Ada Lovelace',
          result: { intersections: [{ genesets: ['2'], size: 5 }] },
        },
      });

    await create('11');
    refresh(fixture);

    expect(component.runIsOwn).toBe(false);
    expect(component.sharedBy).toBe('Ada Lovelace');
    expect(host().textContent).toContain('Shared with you by Ada Lovelace');
    expect(host().textContent).toContain('Rerun as mine');
    expect(host().querySelector('[aria-label="Share this analysis"]')).toBeNull();
    expect(host().querySelector('app-share-run')).toBeNull();
  });

  it('offers Share on an opened run of the user\'s own', async () => {
    gets['/tools/runs/12'] = () =>
      of({
        object: {
          run_id: 12,
          tool: 'upset',
          geneset_ids: [1, 2],
          status: 'completed',
          can_rerun: true,
          is_owner: true,
          shared_by: null,
          result: { intersections: [{ genesets: ['2'], size: 5 }] },
        },
      });

    await create('12');
    refresh(fixture);

    expect(component.runIsOwn).toBe(true);
    expect(component.sharedBy).toBeUndefined();
    expect(host().textContent).not.toContain('Shared with you by');
    expect(host().querySelector('[aria-label="Share this analysis"]')).not.toBeNull();
    expect(host().querySelector('app-share-run')).not.toBeNull();
  });

  it('says how many gene sets an opened result leaves out', async () => {
    gets['/tools/runs/8'] = () =>
      of({
        object: {
          run_id: 8,
          tool: 'abba',
          geneset_ids: [5],
          status: 'completed',
          withheld_genesets: 2,
          result: ABBA_FIXTURE,
        },
      });

    await create('8');

    expect(component.abbaResult).toBe(ABBA_FIXTURE);
    expect(component.withheldNotice).toContain('2 gene set(s)');
  });

  it("shows what is known of an opened run that did not complete", async () => {
    gets['/tools/runs/9'] = () =>
      of({ object: { run_id: 9, tool: 'mset', status: 'failed', problem: 'The run failed.' } });

    await create('9');

    expect(component.errorMessage).toBe('The run failed.');
    expect(component.runId).toBeUndefined();
  });

  it('explains a run that cannot be opened', async () => {
    gets['/tools/runs/10'] = () =>
      throwError(() => ({ status: 409, error: { detail: 'Run 10 does not show its gene sets.' } }));

    await create('10');

    expect(component.errorMessage).toBe('Run 10 does not show its gene sets.');
    expect(component.running).toBe(false);
  });
});

describe('AnalyzeComponent gene sets from the basket or a project (G3-790, G3-796)', () => {
  let fixture: ComponentFixture<AnalyzeComponent>;
  let component: AnalyzeComponent;
  let projects: { list: jest.Mock; genesets: jest.Mock };
  let state$: BehaviorSubject<{ loginAvailable: boolean; authenticated: boolean }>;

  const apiStub = {
    get: (path: string) =>
      path === '/tools' ? of({ object: { tools: TOOL_LIST } }) : (toolForm(path) ?? of({ object: {} })),
    post: () => of({ object: undefined }),
  };

  const project = (id: number, name: string) => ({
    id,
    name,
    notes: '',
    starred: false,
    owner_id: 1,
    owner_name: 'Me',
    is_owner: true,
    public: false,
    geneset_count: 2,
    groups: [],
  });

  async function create(query: Record<string, string> = {}, signedIn = true): Promise<void> {
    TestBed.resetTestingModule();
    state$ = new BehaviorSubject({ loginAvailable: true, authenticated: signedIn });
    projects = {
      list: jest.fn().mockReturnValue(of({ own: [project(7, 'Mine')], shared: [project(8, 'Theirs')] })),
      genesets: jest.fn().mockReturnValue(of({ project_id: 7, genesets: [{ id: 31, name: 'A' }], withheld: 0 })),
    };
    await TestBed.configureTestingModule({
      imports: [AnalyzeComponent],
      providers: [
        MessageService,
        {
          provide: ApiBaseServiceFactory,
          useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory,
        },
        {
          provide: SessionService,
          useValue: {
            ...sessionStub,
            state$,
            get authenticated() {
              return state$.value.authenticated;
            },
            get current() {
              return state$.value;
            },
          },
        },
        { provide: ProjectsService, useValue: projects },
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AnalyzeComponent);
    component = fixture.componentInstance;
    refresh(fixture);
    await fixture.whenStable();
  }

  const host = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    localStorage.removeItem(BASKET_STORAGE_KEY);
  });

  it('opens with the basket selected from "Analyze these"', async () => {
    localStorage.setItem(
      BASKET_STORAGE_KEY,
      JSON.stringify([
        { id: 11, name: 'Eleven', abbreviation: 'E11' },
        { id: 12, name: 'Twelve' },
      ]),
    );
    await create({ from: 'basket' });
    expect(component.genesetIdInput).toEqual(['11', '12']);
    expect(component.handOffNote).toBe('Added 2 gene sets from the basket.');
    // Labelled chips, not bare ids.
    expect(component.knownGenesets.map((option) => option.chip)).toEqual(['GS11 · E11', 'GS12 · Twelve']);
  });

  it('adds the basket to what is selected, without repeats', async () => {
    await create();
    TestBed.inject(BasketService).add([
      { id: 2, name: 'Two' },
      { id: 3, name: 'Three' },
    ]);
    component.genesetIdInput = ['1', '2'];
    component.addFromBasket();
    expect(component.genesetIdInput).toEqual(['1', '2', '3']);
    expect(component.handOffNote).toBe('Added 1 gene set from the basket.');
    component.addFromBasket();
    expect(component.handOffNote).toBe('Every gene set in the basket is selected already.');
  });

  it('offers the user\'s projects, then those shared with them', async () => {
    await create();
    expect(projects.list).toHaveBeenCalledTimes(1);
    expect(component.projectOptions.map((group) => group.label)).toEqual(['Your projects', 'Shared with you']);
    refresh(fixture);
    expect(host().querySelector('.project-picker, p-select[inputid="projectPicker"]')).not.toBeNull();
  });

  it('adds a project\'s gene sets, and says how many are not shared with the user', async () => {
    await create();
    projects.genesets.mockReturnValue(
      of({ project_id: 8, genesets: [{ id: 21, name: 'A' }, { id: 22, name: 'B' }], withheld: 1 }),
    );
    component.selectedProjectId = 8;
    component.addFromProject();
    expect(projects.genesets).toHaveBeenCalledWith(8);
    expect(component.genesetIdInput).toEqual(['21', '22']);
    expect(component.handOffNote).toBe(
      'Added 2 gene sets from "Theirs". 1 other is not shared with you, so cannot be analyzed.',
    );
  });

  it('opens with a project\'s gene sets from "Analyze" on its page (G3-797)', async () => {
    await create({ project: '7' });
    expect(projects.genesets).toHaveBeenCalledWith(7);
    expect(component.selectedProjectId).toBe(7);
    expect(component.genesetIdInput).toEqual(['31']);
  });

  it('says when ?project= is not a project the user can open (G3-797)', async () => {
    await create({ project: '99' });
    expect(projects.genesets).not.toHaveBeenCalled();
    expect(component.handOffError).toBe('Project 99 is not one of yours or shared with you.');
  });

  it('says when a project\'s gene sets could not be read', async () => {
    await create();
    projects.genesets.mockReturnValue(throwError(() => ({ status: 403, error: { detail: 'Project 8 is not shared with you.' } })));
    component.selectedProjectId = 8;
    component.addFromProject();
    expect(component.loadingProject).toBe(false);
    expect(component.handOffError).toBe('Project 8 is not shared with you.');
  });

  it('offers no projects to a signed-out user', async () => {
    await create({}, false);
    expect(projects.list).not.toHaveBeenCalled();
    expect(host().querySelector('.add-from-project')).toBeNull();
    expect(host().querySelector('.add-from-basket')).not.toBeNull();
  });
});
