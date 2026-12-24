import { Component, OnDestroy, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { Subscription, map, switchMap, takeWhile, timer } from 'rxjs';

/* PrimeNG Imports */
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { SelectModule } from 'primeng/select';
import { TooltipModule } from 'primeng/tooltip';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { ProgressBarModule } from 'primeng/progressbar';
import { TableModule } from 'primeng/table';

/* Local Imports */
import { environment } from '../../../environments/environment';
import { SessionService } from '../../services/session.service';
import { BasketGeneSet, BasketService } from '../../services/basket.service';
import { Project, ProjectsService } from '../../services/projects.service';
import { GenesetOption, toOption } from '../../search/geneset-options';
import { describeHttpError } from '../../utils/http-error';
import { AbbaResult, parseGeneList } from './visualizations/abba-models';
import { AbbaResultComponent } from './visualizations/abba-result.component';
import { GenesetPickerComponent } from './geneset-picker.component';
import { groupA, groupB, toggleGroupB, tricliqueGroupProblem } from './triclique-groups';
import {
  defaultRunThresholds,
  describeThresholds,
  RunThresholds,
  THRESHOLD_MODES,
  ThresholdChoice,
  thresholdParams,
  thresholdProblem,
} from './run-thresholds';
import { InputNumberModule } from 'primeng/inputnumber';
import { SearchFiltersComponent } from '../../components/searchfilters/search-filters.component';
import { activeFilterCount, emptyFilters, SearchFilters } from '../../search/search-filters';
import { ToolResultComponent } from './visualizations/tool-result.component';
import { UpsetPlotComponent } from './visualizations/upset-plot.component';
import { upsetModel, UpSetModel } from './visualizations/models';
import {
  defaultOptionValues,
  optionParameters,
  optionProblem,
  OptionValues,
  ToolField,
  ToolOptionDefinition,
  toOptionDefinitions,
  visibleOptions,
} from './tool-options';
import {
  ABBA_SPECIES,
  ABBA_TIERS,
  abbaCanRun,
  AbbaOptions,
  abbaProblem,
  abbaRequestBody,
  defaultAbbaOptions,
  MIN_GENESETS_CHOICES,
  minGenesChoices,
  toggled,
} from './abba-options';
import { renderAfter } from '../../utils/render-after';
import { RunActionsComponent } from '../../runs/run-actions.component';
import { ShareRunComponent } from '../../runs/share-run.component';
import {
  describeRunError,
  geneCountsFromIntersections,
  TOOL_LABELS,
  ToolRunDetail,
  toolLabel,
} from '../../runs/tool-runs';

interface UpSetIntersection {
  geneset_ids: string[];
  size: number;
}

interface UpSetResult {
  tool: string;
  geneset_ids: number[];
  gene_counts: Record<string, number>;
  /** Whether only in-threshold genes were used; absent means they were. */
  thresholds?: ThresholdChoice | null;
  intersections: UpSetIntersection[];
  /** The AsyncTask run, to download or rerun; absent for an in-process run. */
  run_id?: number | null;
}

/**
 * Request bounds, mirroring `UpSetRequest` in `api/schemas/tools.py`.
 *
 * Duplicated deliberately: the point is to say *why* a run is rejected before spending a
 * round trip on a 422 whose generic detail the user cannot act on. If the API bounds move,
 * these move with them -- `test_upset_request_bounds_match_the_ui` in the API suite fails
 * if they diverge.
 */
const MAX_GENESETS = 20;
const MIN_GENESETS = 2;
/** Combinations grow as 2^n - 1, so expanding the empty ones is capped lower. */
const MAX_GENESETS_WITH_ZEROS = 10;

interface ToolOption {
  label: string;
  value: string;
  /** What the tool does, shown as a tooltip on its entry in the picker. */
  description?: string;
  /** Why a tool is not selectable yet, shown to the user. */
  disabledReason?: string;
  /** Qualifies how a successful result should be read, if anything does. */
  caveat?: string;
}

interface ToolRunResult {
  tool: string;
  geneset_ids: number[];
  gene_counts: Record<string, number>;
  caveat?: string | null;
  thresholds?: ThresholdChoice | null;
  result: Record<string, unknown>;
  /** The AsyncTask run, to download or rerun; absent for an in-process run. */
  run_id?: number | null;
}

/**
 * What `POST /tools/...` answers (202) when an AsyncTask run outlasts the API's wait:
 * everything the completed response carries except the result, plus the run to poll.
 */
interface PendingRun {
  tool: string;
  geneset_ids: number[];
  gene_counts: Record<string, number>;
  caveat?: string | null;
  thresholds?: ThresholdChoice | null;
  run_id: number;
  status: string;
}

/** `GET /tools/runs/{run_id}`, as the poll reads it. */
type ToolRunStatus = Pick<ToolRunDetail, 'run_id' | 'status' | 'workflow_id' | 'result' | 'problem'>;

/** Either response shape, so the two request branches unify. */
type AnyToolResult = UpSetResult | ToolRunResult | PendingRun;

/** How often a pending run is polled. */
export const RUN_POLL_INTERVAL_MS = 2000;

/**
 * A 202 body rather than a result. Told apart by shape, not HTTP status, because the
 * API service resolves every 2xx alike: a completed generic result always has `result`,
 * a completed UpSet always has `intersections`, and only a pending run has neither.
 */
function isPendingRun(body: AnyToolResult | undefined): body is PendingRun {
  return (
    !!body &&
    typeof (body as PendingRun).run_id === 'number' &&
    (body as PendingRun).status === 'running' &&
    !('result' in body) &&
    !('intersections' in body)
  );
}

/**
 * UpSet as the page draws it, from either shape: `POST /tools/upset`'s typed result, or the
 * generic one a rerun, a wait or a stored run gives (the tool's own output, whose
 * intersections name ``genesets``). A stored run keeps no gene counts, so they are rebuilt
 * from the intersections.
 */
function asUpSetResult(body: UpSetResult | ToolRunResult): UpSetResult {
  if ('intersections' in body) {
    return body;
  }
  const raw = (body.result?.['intersections'] ?? []) as { genesets: string[]; size: number }[];
  const intersections = raw.map((item) => ({ geneset_ids: item.genesets, size: item.size }));
  const counts = Object.keys(body.gene_counts ?? {}).length
    ? body.gene_counts
    : geneCountsFromIntersections(body.geneset_ids ?? [], intersections);
  return {
    tool: 'UpSet',
    geneset_ids: body.geneset_ids,
    gene_counts: counts,
    thresholds: body.thresholds,
    intersections,
    run_id: body.run_id,
  };
}

/** The shape `describeError` reads off a failed request. */
interface HttpFailure {
  status?: number;
  error?: { detail?: string };
}

interface ToolAvailability {
  available: boolean;
  reason?: string | null;
  caveat?: string | null;
}

/** One-line descriptions shown as a tooltip on each tool in the picker. */
const TOOL_DESCRIPTIONS: Record<string, string> = {
  upset:
    'Counts the genes in every exact combination of the chosen gene sets, shown as an UpSet plot.',
  hypergeometric:
    "Fisher's exact test of whether two gene sets share more, or fewer, genes than chance.",
  dbscan:
    'Density-based clustering of gene sets by the genes they share; gene sets that fit no cluster are left out.',
  geneset_graph:
    'Draws the gene sets and their genes as a graph, with genes ranked by how many of the gene sets hold them.',
  triclique:
    'Finds the largest group of genes shared by gene sets from two groups: the maximum clique across a three-part graph.',
  mset: 'Randomization-based test of whether two gene lists overlap more, or less, than chance, against a background of genes.',
  phenome_map:
    'Builds a hierarchy of the gene sets from the genes they share, from small overlaps of many gene sets to large ones of few.',
  boolean_algebra: "Union, intersection or difference of the gene sets' genes, including homologs.",
  combine:
    'Combines the gene sets into one table of which genes each gene set holds, merging homologous genes.',
  jaccard_clustering:
    'Hierarchical clustering of the gene sets by how similar their genes are, drawn as a dendrogram and a sunburst.',
  jaccard_similarity:
    'Scores how similar each pair of gene sets is: the Jaccard coefficient of their genes, with a p-value.',
  abba: 'Starting from seed genes, finds the gene sets that hold several of them, then other genes those gene sets share.',
};

/**
 * Run a GeneWeaver v3 analysis tool over gene sets and show the result.
 *
 * This is the first page that exercises the ported tools end to end: the API resolves
 * the gene sets from the database, runs the tool, and returns data. It intentionally
 * covers one tool -- UpSet -- because that is the one with no native binary and no
 * dependency on `gene_rank` or `jaccard_distribution_results`, which are empty across
 * local, dev and sqa.
 *
 * Runs are synchronous today. When tool execution moves to AsyncTask the API will return
 * a run id instead of a result, and this page grows status polling; the tool picker and
 * result table stay.
 */
@Component({
  selector: 'app-analyze',
  imports: [
    CommonModule,
    FormsModule,
    ButtonModule,
    CardModule,
    SelectModule,
    TooltipModule,
    InputTextModule,
    MessageModule,
    ProgressBarModule,
    TableModule,
    AbbaResultComponent,
    GenesetPickerComponent,
    InputNumberModule,
    SearchFiltersComponent,
    ToolResultComponent,
    UpsetPlotComponent,
    RunActionsComponent,
    ShareRunComponent,
  ],
  templateUrl: './analyze.component.html',
})
export class AnalyzeComponent implements OnInit, OnDestroy {
  private apiBaseServiceFactory = inject(ApiBaseServiceFactory);
  private route = inject(ActivatedRoute);
  session = inject(SessionService);
  /** Marks the view for checking after async updates: the app runs without zone.js. */
  private readonly changes = inject(ChangeDetectorRef);

  private gwApi: ApiBaseService;

  /** Gene set ids as typed by the user; validated before the call. */
  genesetIdInput: string[] = [];

  readonly basket = inject(BasketService);
  private readonly projects = inject(ProjectsService);
  /** Gene sets brought in from the basket or a project, so the picker can label them. */
  knownGenesets: GenesetOption[] = [];
  /** The user's projects and those shared with them, to take gene sets from (G3-796). */
  projectOptions: { label: string; items: Project[] }[] = [];
  projectsLoading = false;
  private projectsRequested = false;
  selectedProjectId?: number;
  loadingProject = false;
  /** `?project=<id>`: "Analyze" on a project's page (G3-797), added once projects are listed. */
  private pendingProjectId?: number;
  /** What happened when gene sets were last brought in from the basket or a project. */
  handOffNote?: string;
  handOffError?: string;
  private sessionChanges?: Subscription;

  /**
   * Which of each gene set's genes take part: every gene (the default), each gene set's
   * stored threshold, or the run's own cutoffs (`run-thresholds.ts`). Run-wide rather than a
   * tool option -- every tool's genes come through the same resolver -- so it is sent with
   * every tool and kept when the tool changes.
   */
  runThresholds: RunThresholds = defaultRunThresholds();
  readonly thresholdModes = THRESHOLD_MODES;
  readonly describeThresholds = describeThresholds;

  get thresholdProblem(): string | undefined {
    return thresholdProblem(this.runThresholds);
  }

  /** Filters narrowing the gene set suggestions, as on the search page (G3-777, G3-764). */
  searchFilters: SearchFilters = emptyFilters();
  showSearchFilters = false;

  get searchFilterCount(): number {
    return activeFilterCount(this.searchFilters);
  }

  /** None until `GET /tools` answers and a runnable tool is chosen. */
  private tool = '';
  /** The selected tool's form, from `GET /tools/{tool}` (G3-802). */
  optionDefinitions: ToolOptionDefinition[] = [];
  /** The selected tool's option values, keyed by API parameter name. */
  optionValues: OptionValues = {};
  /** Each tool's form once fetched; a tool's options do not change within a visit. */
  private readonly toolForms = new Map<string, ToolOptionDefinition[]>();
  /**
   * The tools whose forms are being fetched. Per tool, and cleared when each request ends
   * whichever tool is selected by then: a single marker cleared only for the selected tool
   * stayed set after switching away and back, disabling Run for the rest of the visit.
   */
  private readonly formsLoading = new Set<string>();
  /** Why the selected tool's form could not be loaded. */
  optionsError?: string;
  /**
   * Gene lists typed for one tool (emphasis genes), kept for the next that takes them:
   * they describe the user's interest, not the tool.
   */
  private rememberedGenes: OptionValues = {};

  get selectedTool(): string {
    return this.tool;
  }

  /** Changing tool resets its options to legacy's defaults; options are per tool. */
  set selectedTool(value: string) {
    if (value !== this.tool) {
      this.tool = value;
      this.abbaOptions = defaultAbbaOptions();
      this.loadToolForm(value);
    }
  }

  /** While the selected tool's form is being fetched. */
  get optionsLoading(): boolean {
    return this.formsLoading.has(this.tool);
  }

  /**
   * Fetch a tool's form (`GET /tools/{tool}`) and show it at its defaults. ABBA's options
   * are its own (`abba-options.ts`): it is a gene search, not a gene set tool.
   */
  private loadToolForm(tool: string): void {
    this.optionsError = undefined;
    const known = tool === 'abba' ? [] : this.toolForms.get(tool);
    if (known) {
      this.showToolForm(known);
      return;
    }
    this.showToolForm([]);
    if (this.formsLoading.has(tool)) {
      return; // Already on its way: shown when it arrives, if this tool is still selected.
    }
    this.formsLoading.add(tool);
    this.gwApi
      .get<{ parameters?: ToolField[] }>(`/tools/${tool}`)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          const form = toOptionDefinitions(response.object?.parameters);
          this.toolForms.set(tool, form);
          this.formsLoading.delete(tool);
          if (this.tool === tool) {
            this.showToolForm(form);
          }
        },
        error: (error: HttpFailure) => {
          // Not cached, so selecting the tool again asks again.
          this.formsLoading.delete(tool);
          if (this.tool === tool) {
            this.optionsError = `The ${toolLabel(tool)} options could not be loaded. ${this.describeError(error)}`;
          }
        },
      });
  }

  /** Show a form at its defaults, keeping any gene list typed for an earlier tool. */
  private showToolForm(form: ToolOptionDefinition[]): void {
    for (const option of this.optionDefinitions) {
      if (option.kind === 'genes') {
        this.rememberedGenes[option.key] = this.optionValues[option.key];
      }
    }
    this.optionDefinitions = form;
    this.optionValues = defaultOptionValues(form);
    for (const option of form) {
      if (option.kind === 'genes' && option.key in this.rememberedGenes) {
        this.optionValues[option.key] = this.rememberedGenes[option.key];
      }
    }
  }

  // --- Triclique: the run's gene sets split into two groups ---------------------------

  /** The gene sets marked as group B; kept across edits to the list, used if still in it. */
  tricliqueMarked: number[] = [];

  get isTriclique(): boolean {
    return this.selectedTool === 'triclique';
  }

  get tricliqueGroupA(): number[] {
    return groupA(this.genesetIds, this.tricliqueMarked);
  }

  get tricliqueGroupB(): number[] {
    return groupB(this.genesetIds, this.tricliqueMarked);
  }

  get tricliqueProblem(): string | undefined {
    return this.isTriclique ? tricliqueGroupProblem(this.genesetIds, this.tricliqueMarked) : undefined;
  }

  toggleGroupB(id: number): void {
    this.tricliqueMarked = toggleGroupB(this.tricliqueMarked, id);
  }

  // --- ABBA: a gene-centred search, seeded with genes and optionally gene sets ---------

  readonly abbaTiers = ABBA_TIERS;
  readonly abbaSpecies = ABBA_SPECIES;
  readonly minGenesetsChoices = MIN_GENESETS_CHOICES;
  /** The seed genes as typed; parsed by `abbaGenes`. */
  abbaGenesText = '';
  abbaOptions: AbbaOptions = defaultAbbaOptions();
  abbaResult?: AbbaResult;
  /** When the ABBA result arrived: legacy's "Date" in the run information. */
  abbaRanAt?: Date;

  get isAbba(): boolean {
    return this.selectedTool === 'abba';
  }

  get abbaGenes(): string[] {
    return parseGeneList(this.abbaGenesText);
  }

  get minGenesChoices(): (number | null)[] {
    return minGenesChoices(this.abbaGenes.length);
  }

  /** Why the ABBA search as entered cannot be sent. */
  get abbaProblem(): string | undefined {
    return this.isAbba ? abbaProblem(this.abbaGenes, this.genesetIds, this.abbaOptions) : undefined;
  }

  /**
   * Fewer seed genes can take away the chosen minimum: the select then shows Auto, so the
   * request must send Auto too, not a hidden threshold the list no longer offers.
   */
  seedGenesChanged(): void {
    if (!this.minGenesChoices.includes(this.abbaOptions.minGenes)) {
      this.abbaOptions.minGenes = null;
    }
  }

  /** A choice from an Auto-or-number select, by index; index 0 is Auto. */
  chooseThreshold(key: 'minGenes' | 'minGenesets', choices: (number | null)[], index: number): void {
    if (index >= 0 && index < choices.length) {
      this.abbaOptions[key] = choices[index];
    }
  }

  toggleTier(id: number): void {
    this.abbaOptions.tiers = toggled(this.abbaOptions.tiers, id);
  }

  toggleSpecies(id: number): void {
    this.abbaOptions.speciesIds = toggled(this.abbaOptions.speciesIds, id);
  }

  /** Gene sets picked in an ABBA result, handed back to the form for another tool. */
  useGenesets(ids: number[]): void {
    this.genesetIdInput = ids.map(String);
    const upset = this.tools.find((tool) => tool.value === 'upset' && !tool.disabledReason);
    if (upset) {
      this.selectedTool = upset.value;
    }
  }

  /** UpSet's zero-size intersections, which also lower the gene set limit. */
  get includeZeros(): boolean {
    return this.optionValues['include_zeros'] === true;
  }

  set includeZeros(value: boolean) {
    this.optionValues['include_zeros'] = value;
  }

  /**
   * Loaded from `GET /tools` rather than hardcoded.
   *
   * This list used to name five of the nine tools, so four -- BooleanAlgebra, Combine,
   * JaccardClustering, JaccardSimilarity -- were invisible, and the page understated the
   * port. The API knows what is registered and what can actually run, so it is the only
   * thing that cannot drift from reality.
   */
  tools: ToolOption[] = [];
  toolsLoading = true;
  toolsError?: string;

  running = false;
  /** The plot's model, rebuilt only when the result changes, so it is not redrawn on
   * every change-detection pass. */
  upsetPlot?: UpSetModel;
  private upsetResult?: UpSetResult;

  get result(): UpSetResult | undefined {
    return this.upsetResult;
  }

  set result(value: UpSetResult | undefined) {
    this.upsetResult = value;
    // Tolerant of a short response: a missing field must not leave the page stuck running.
    this.upsetPlot = value
      ? upsetModel(value.geneset_ids ?? [], value.gene_counts ?? {}, value.intersections ?? [])
      : undefined;
  }
  genericResult?: ToolRunResult;
  errorMessage?: string;
  /** Set while a run accepted by AsyncTask is being polled to completion. */
  pendingRunId?: number;
  private poll?: Subscription;

  /** The stored run the result on show came from, to download or rerun it (G3-840). */
  runId?: number;
  runTool?: string;
  /** While a rerun of the result on show is being submitted. */
  rerunning = false;
  /** Gene sets left out of an opened run's result because they are no longer readable. */
  withheldNotice?: string;
  /** Who shared the run on show, when it is another user's (G3-845). */
  sharedBy?: string;
  /** Whether the run on show is the user's own, so theirs to share. */
  runIsOwn = true;
  sharingOpen = false;

  constructor() {
    this.gwApi = this.apiBaseServiceFactory.create(environment.urls.geneWeaverApi);
  }

  ngOnInit(): void {
    this.loadTools();
    // `?from=basket`: "Analyze these" on the basket page (G3-790).
    if (this.route.snapshot.queryParamMap.get('from') === 'basket') {
      this.addFromBasket();
    }
    // `?project=<id>`: "Analyze" on a project's page (G3-797).
    const project = Number(this.route.snapshot.queryParamMap.get('project'));
    if (Number.isInteger(project) && project > 0) {
      this.pendingProjectId = project;
    }
    // Projects are the user's: list them once signed in.
    this.sessionChanges = this.session.state$?.pipe(renderAfter(this.changes)).subscribe((state) => {
      if (state?.authenticated && !this.projectsRequested) {
        this.loadProjects();
      }
    });
    // `?run=<id>`: a stored run opened from My analyses.
    const run = Number(this.route.snapshot.queryParamMap.get('run'));
    if (Number.isInteger(run) && run > 0) {
      this.openRun(run);
    }
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
    this.stopPolling();
  }

  /**
   * Add gene sets to the selection, labelled, skipping those already in it; how many were
   * new. Gene sets come from the basket or a project (G3-790, G3-796).
   */
  private addGenesets(genesets: BasketGeneSet[]): number {
    const have = new Set(this.genesetIds);
    const fresh = genesets.filter((geneset) => !have.has(geneset.id) && !!have.add(geneset.id));
    this.knownGenesets = [...this.knownGenesets, ...genesets.map((geneset) => toOption(geneset))];
    if (fresh.length) {
      this.genesetIdInput = [...this.genesetIdInput, ...fresh.map((geneset) => String(geneset.id))];
    }
    return fresh.length;
  }

  /** Add the basket's gene sets to the selection. */
  addFromBasket(): void {
    this.handOffError = undefined;
    const added = this.addGenesets(this.basket.genesets());
    this.handOffNote = added
      ? `Added ${added} gene set${added === 1 ? '' : 's'} from the basket.`
      : 'Every gene set in the basket is selected already.';
  }

  /** The user's projects and those shared with them. */
  loadProjects(): void {
    this.projectsRequested = true;
    this.projectsLoading = true;
    this.projects
      .list()
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: ({ own, shared }) => {
          this.projectOptions = [
            { label: 'Your projects', items: own },
            { label: 'Shared with you', items: shared },
          ].filter((group) => group.items.length);
          this.projectsLoading = false;
          this.addPendingProject();
        },
        error: (error: HttpFailure) => {
          this.projectsLoading = false;
          this.handOffError = describeHttpError(error, 'list your projects');
        },
      });
  }

  /** Bring in the project `?project=` named, if it is one of the listed projects. */
  private addPendingProject(): void {
    const projectId = this.pendingProjectId;
    this.pendingProjectId = undefined;
    if (projectId === undefined) {
      return;
    }
    if (!this.projectOptions.some((group) => group.items.some((project) => project.id === projectId))) {
      this.handOffError = `Project ${projectId} is not one of yours or shared with you.`;
      return;
    }
    this.selectedProjectId = projectId;
    this.addFromProject();
  }

  get hasProjects(): boolean {
    return this.projectOptions.some((group) => group.items.length);
  }

  /** Add the chosen project's gene sets -- those the user can read -- to the selection. */
  addFromProject(): void {
    const projectId = this.selectedProjectId;
    const project = this.projectOptions
      .flatMap((group) => group.items)
      .find((candidate) => candidate.id === projectId);
    if (!project || this.loadingProject) {
      return;
    }
    this.loadingProject = true;
    this.handOffError = undefined;
    this.handOffNote = undefined;
    this.projects
      .genesets(project.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          this.loadingProject = false;
          const added = this.addGenesets(result.genesets);
          const notes = [
            added
              ? `Added ${added} gene set${added === 1 ? '' : 's'} from "${project.name}".`
              : result.genesets.length
                ? `Every gene set in "${project.name}" is selected already.`
                : `"${project.name}" has no gene sets you can read.`,
          ];
          if (result.withheld) {
            notes.push(
              `${result.withheld} other${result.withheld === 1 ? ' is' : 's are'} not shared with you, ` +
                'so cannot be analyzed.',
            );
          }
          this.handOffNote = notes.join(' ');
        },
        error: (error: HttpFailure) => {
          this.loadingProject = false;
          this.handOffError = describeHttpError(error, `read the gene sets of "${project.name}"`);
        },
      });
  }

  /** Fetch the registered tools and whether each can run. */
  private loadTools(): void {
    this.gwApi.get<{ tools: Record<string, ToolAvailability> }>('/tools').pipe(renderAfter(this.changes)).subscribe({
      next: (response) => {
        const tools = response.object?.tools ?? {};
        this.tools = Object.entries(tools)
          .map(([value, state]) => ({
            value,
            label: TOOL_LABELS[value] ?? value,
            description: TOOL_DESCRIPTIONS[value],
            disabledReason: state.available ? undefined : (state.reason ?? undefined),
            caveat: state.caveat ?? undefined,
          }))
          // Runnable tools first, then alphabetical, so the usable ones are not buried
          // among the blocked ones.
          .sort(
            (a, b) =>
              Number(!!a.disabledReason) - Number(!!b.disabledReason) ||
              a.label.localeCompare(b.label),
          );
        // Prefer UpSet: it is the one tool with a real visualisation rather than a raw
        // result dump, so it is the most useful default. Fall back to whatever else runs.
        const preferred =
          this.tools.find((tool) => tool.value === 'upset' && !tool.disabledReason) ??
          this.tools.find((tool) => !tool.disabledReason);
        if (preferred) {
          this.selectedTool = preferred.value;
        }
        this.toolsLoading = false;
      },
      error: (error: HttpFailure) => {
        this.toolsError = this.describeError(error);
        this.toolsLoading = false;
      },
    });
  }

  get selectedToolCaveat(): string | undefined {
    return this.tools.find((tool) => tool.value === this.selectedTool)?.caveat;
  }

  /** UpSet has a bespoke endpoint and plot; everything else uses the generic one. */
  get isUpSet(): boolean {
    return this.selectedTool === 'upset';
  }

  get toolOptions(): ToolOption[] {
    return this.tools.map((tool) => ({
      ...tool,
      label: tool.disabledReason ? `${tool.label} — not yet available` : tool.label,
    }));
  }

  get selectedToolReason(): string | undefined {
    return this.tools.find((tool) => tool.value === this.selectedTool)?.disabledReason;
  }

  /** The selected tool's options, less any its other choices hide. */
  get visibleOptions(): ToolOptionDefinition[] {
    return visibleOptions(this.optionDefinitions, this.optionValues);
  }

  /** Why the options as entered cannot be sent, e.g. a blank or zero epsilon. */
  get optionProblem(): string | undefined {
    return optionProblem(this.optionDefinitions, this.optionValues);
  }

  /** The HTML id of an option's control; its help text is `<id>-help`. */
  optionId(option: ToolOptionDefinition): string {
    return `option-${option.key}`;
  }

  /** A select's choice, by index, so a choice keeps its type (5000, not "5000"). */
  choose(option: ToolOptionDefinition, index: number): void {
    if (option.kind === 'select' && option.choices[index]) {
      this.optionValues[option.key] = option.choices[index].value;
    }
  }

  trackOption(_index: number, option: ToolOptionDefinition): string {
    return option.key;
  }

  /** Gene set ids that parsed as positive integers. */
  get genesetIds(): number[] {
    return this.genesetIdInput
      .map((value) => Number(String(value).trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
  }

  get invalidEntries(): string[] {
    return this.genesetIdInput.filter((value) => {
      const parsed = Number(String(value).trim());
      return !Number.isInteger(parsed) || parsed <= 0;
    });
  }

  /**
   * Why the current selection cannot be run, or `undefined` if it can.
   *
   * Reported locally rather than as a server 422: the API's detail message is correct but
   * arrives after the request, and the Run button should not offer a call that is known to
   * fail.
   */
  get limitViolation(): string | undefined {
    if (this.isAbba) {
      return undefined; // ABBA's own bounds are in `abbaProblem`.
    }
    const count = this.genesetIds.length;
    if (count < MIN_GENESETS) {
      return undefined; // Not an error yet -- the user is still typing.
    }
    if (count > MAX_GENESETS) {
      return `Select at most ${MAX_GENESETS} gene sets; ${count} entered.`;
    }
    if (this.isUpSet && this.includeZeros && count > MAX_GENESETS_WITH_ZEROS) {
      return (
        `Including empty combinations is limited to ${MAX_GENESETS_WITH_ZEROS} gene sets ` +
        `(${count} entered), because the number of combinations grows as 2^n - 1. ` +
        `Clear the checkbox, or use fewer gene sets.`
      );
    }
    return undefined;
  }

  /** Running an analysis requires signing in; the API refuses anonymous runs with 401. */
  get signedIn(): boolean {
    return this.session.authenticated;
  }

  get canRun(): boolean {
    if (this.isAbba) {
      return (
        this.signedIn &&
        !this.running &&
        !this.toolsLoading &&
        !this.selectedToolReason &&
        this.invalidEntries.length === 0 &&
        !this.thresholdProblem &&
        abbaCanRun(this.abbaGenes, this.genesetIds, this.abbaOptions)
      );
    }
    return (
      this.signedIn &&
      !this.running &&
      !this.toolsLoading &&
      this.tools.length > 0 &&
      !this.selectedToolReason &&
      !this.optionsLoading &&
      !this.optionsError &&
      this.invalidEntries.length === 0 &&
      this.genesetIds.length >= MIN_GENESETS &&
      !this.limitViolation &&
      !this.optionProblem &&
      !this.tricliqueProblem &&
      !this.thresholdProblem
    );
  }

  /** Gene sets that resolved to no genes -- usually the reason an intersection is empty. */
  get emptyGenesets(): string[] {
    if (!this.result) {
      return [];
    }
    return Object.entries(this.result.gene_counts)
      .filter(([, count]) => count === 0)
      .map(([genesetId]) => genesetId);
  }

  run(): void {
    if (!this.canRun) {
      return;
    }
    this.stopPolling();
    this.running = true;
    this.resetOutput();

    if (this.isAbba) {
      this.runAbba();
      return;
    }

    // UpSet keeps its own endpoint because the plot reads a typed, reshaped response.
    // Every other tool returns its own output verbatim, which this page renders as JSON
    // until each gets a proper visualisation (the ported tools dropped legacy's SVG, so
    // every chart is net-new front-end work).
    // Both branches take the same type parameter so the two observables unify -- a
    // union of differently-typed observables has no callable `subscribe`.
    // UpSet's endpoint takes its options at the top level of the body.
    const parameters = { ...this.toolParameters(), ...thresholdParams(this.runThresholds) };
    const request$ = this.isUpSet
      ? this.gwApi.post<AnyToolResult>('/tools/upset', {
          geneset_ids: this.genesetIds,
          ...parameters,
        })
      : this.gwApi.post<AnyToolResult>(`/tools/${this.selectedTool}`, {
          geneset_ids: this.genesetIds,
          parameters,
        });

    const tool = this.selectedTool;
    request$.pipe(renderAfter(this.changes)).subscribe({
      next: (response) => this.show(tool, response.object as AnyToolResult | undefined),
      error: (error: HttpFailure) => {
        this.errorMessage = this.describeError(error);
        this.running = false;
      },
    });
  }

  /**
   * ABBA runs on AsyncTask like every tool, so it answers the same way: the result if the
   * search finishes within the API's wait, otherwise a run id to poll. Searches take 20-60
   * seconds, so polling is the usual case.
   */
  private runAbba(): void {
    this.gwApi
      .post<AnyToolResult>(
        '/tools/abba',
        abbaRequestBody(this.abbaGenes, this.genesetIds, this.abbaOptions, this.runThresholds),
      )
      .pipe(renderAfter(this.changes)).subscribe({
        next: (response) => this.show('abba', response.object as AnyToolResult | undefined),
        error: (error: HttpFailure) => {
          this.errorMessage = this.describeError(error);
          this.running = false;
        },
      });
  }

  /**
   * Show what a run answered, whichever way it arrived: a new run, a rerun, a run waited on,
   * or a stored run opened by id. A run still going is waited on instead. Keeps the run's id
   * for Download and Rerun.
   */
  private show(tool: string, body: AnyToolResult | undefined): void {
    if (isPendingRun(body)) {
      // Still running on AsyncTask after the API's wait: poll it rather than treating the
      // 202 body as a finished, empty result.
      this.pollUntilFinished(body);
      return;
    }
    this.running = false;
    if (tool === 'abba') {
      this.showAbba((body as ToolRunResult | undefined)?.result);
    } else if (tool === 'upset') {
      this.result = body ? asUpSetResult(body as UpSetResult | ToolRunResult) : undefined;
    } else {
      this.genericResult = body as ToolRunResult | undefined;
    }
    const runId = (body as { run_id?: number | null } | undefined)?.run_id;
    this.runId = typeof runId === 'number' ? runId : undefined;
    this.runTool = tool;
  }

  private resetOutput(): void {
    this.result = undefined;
    this.genericResult = undefined;
    this.abbaResult = undefined;
    this.errorMessage = undefined;
    this.withheldNotice = undefined;
    this.runId = undefined;
    this.sharedBy = undefined;
    this.runIsOwn = true;
  }

  /** Submit the result on show again, as a new run (`POST /tools/runs/{id}/rerun`). */
  rerunCurrent(): void {
    const runId = this.runId;
    const tool = this.runTool;
    if (runId === undefined || !tool) {
      return;
    }
    this.stopPolling();
    this.resetOutput();
    this.running = true;
    this.rerunning = true;
    this.gwApi
      .post<AnyToolResult>(`/tools/runs/${runId}/rerun`, {})
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          this.rerunning = false;
          this.show(tool, response.object as AnyToolResult | undefined);
        },
        error: (error: HttpFailure) => {
          this.rerunning = false;
          this.running = false;
          this.errorMessage = describeRunError(error, 'rerun this analysis');
        },
      });
  }

  /** Show a stored run: its result if complete, a wait if running, what is known if not. */
  openRun(runId: number): void {
    this.stopPolling();
    this.resetOutput();
    this.running = true;
    this.gwApi
      .get<ToolRunDetail>(`/tools/runs/${runId}`)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          const run = response.object;
          const tool = run?.tool ?? '';
          const body = {
            tool,
            geneset_ids: run?.geneset_ids ?? [],
            gene_counts: {},
            run_id: run?.run_id ?? runId,
          };
          if (run?.status === 'running') {
            this.pollUntilFinished({ ...body, status: 'running' });
            return;
          }
          if (run?.status !== 'completed' || !run.result) {
            this.running = false;
            this.errorMessage =
              run?.problem ?? `The ${toolLabel(tool)} run ended ${run?.status ?? 'unknown'}.`;
            return;
          }
          this.show(tool, { ...body, result: run.result });
          if (run.is_owner === false) {
            this.runIsOwn = false;
            this.sharedBy = run.shared_by ?? 'another user';
          }
          if (run.withheld_genesets) {
            this.withheldNotice =
              `${run.withheld_genesets} gene set(s) in this result are left out: ` +
              'you can no longer read them.';
          }
        },
        error: (error: HttpFailure) => {
          this.running = false;
          this.errorMessage = describeRunError(error, 'open this run');
        },
      });
  }

  private showAbba(result: Record<string, unknown> | undefined): void {
    this.abbaResult = result as AbbaResult | undefined;
    this.abbaRanAt = new Date();
  }

  /** Options for the selected tool, as `optionParameters` sends them, plus Triclique's groups. */
  private toolParameters(): Record<string, unknown> {
    const parameters = optionParameters(this.optionDefinitions, this.optionValues);
    if (this.isTriclique) {
      parameters['group_b'] = this.tricliqueGroupB;
    }
    return parameters;
  }

  /**
   * Poll a run AsyncTask accepted until it stops, then show it as if it had returned
   * synchronously. A run that stops without completing is an error naming its status;
   * AsyncTask records no cause, so the workflow id is given to find one.
   */
  private pollUntilFinished(pending: PendingRun): void {
    this.pendingRunId = pending.run_id;
    this.poll = timer(RUN_POLL_INTERVAL_MS, RUN_POLL_INTERVAL_MS)
      .pipe(
        switchMap(() => this.gwApi.get<ToolRunStatus>(`/tools/runs/${pending.run_id}`)),
        map((response) => response.object as ToolRunStatus),
        takeWhile((run) => run.status === 'running', true),
      )
      .pipe(renderAfter(this.changes)).subscribe({
        next: (run) => {
          if (run.status === 'running') {
            return;
          }
          this.pendingRunId = undefined;
          if (run.status !== 'completed' || !run.result) {
            this.running = false;
            this.errorMessage =
              run.problem ??
              `The ${toolLabel(pending.tool)} run ended ${run.status}` +
                (run.workflow_id ? ` (workflow ${run.workflow_id}).` : '.');
            return;
          }
          this.show(pending.tool, {
            tool: pending.tool,
            geneset_ids: pending.geneset_ids,
            gene_counts: pending.gene_counts,
            caveat: pending.caveat,
            thresholds: pending.thresholds,
            result: run.result,
            run_id: pending.run_id,
          });
        },
        error: (error: HttpFailure) => {
          this.pendingRunId = undefined;
          this.errorMessage = this.describeError(error);
          this.running = false;
        },
      });
  }

  private stopPolling(): void {
    this.poll?.unsubscribe();
    this.poll = undefined;
    this.pendingRunId = undefined;
  }

  clear(): void {
    this.stopPolling();
    this.running = false;
    this.resetOutput();
  }

  /** Whether there is anything for Clear to clear. */
  get hasOutput(): boolean {
    return !!(this.result || this.genericResult || this.abbaResult || this.errorMessage);
  }

  /** Turn an HTTP failure into something a user can act on. */
  private describeError(error: HttpFailure): string {
    const detail = error?.error?.detail;
    if (error?.status === 403) {
      // The API words a private gene set and a missing one alike, so as not to say which
      // ids exist; say both here.
      return (
        (detail ?? 'Not authorised to read one or more of those gene sets.') +
        ' Each may be private to someone else, or may not exist.'
      );
    }
    if (error?.status === 401) {
      // The session may have expired mid-visit; ask again rather than show a bare 401.
      this.session.refresh();
      return detail ?? 'Sign in to run an analysis.';
    }
    if (error?.status === 422) {
      return detail ?? 'Those parameters were rejected. Check the gene set ids.';
    }
    if (error?.status === 503) {
      return detail ?? 'The server is busy with other searches. Try again in a minute.';
    }
    if (error?.status === 0) {
      return `Could not reach the API at ${environment.urls.geneWeaverApi}. Is it running?`;
    }
    return detail ?? `The run failed (HTTP ${error?.status ?? 'unknown'}).`;
  }

  label(intersection: UpSetIntersection): string {
    return intersection.geneset_ids.join(' ∩ ');
  }
}
