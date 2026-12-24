import { Routes } from '@angular/router';
import { HomeComponent } from "./pages/home/home.component";

export const appRoutes: Routes = [
    { path: '', component: HomeComponent },
    { path: 'home', component: HomeComponent },
    { path: 'search', component: HomeComponent, data: { searchIntent: true } },
    // Lazy-loaded too: the gene set page and its similar gene sets charts (D3) are not
    // needed to show the search, and with Angular 21 and PrimeNG 21 eager they took the
    // initial bundle past the stage/prod budget (2 MB).
    {
        path: 'geneset/:id',
        loadComponent: () =>
            import('./pages/geneset/geneset.component').then(m => m.GeneSetComponent)
    },
    // Lazy-loaded: the analyze page pulls in PrimeNG table/chips/card modules that
    // nothing else needs, and the initial bundle is already close to its budget.
    {
        path: 'analyze',
        loadComponent: () =>
            import('./pages/analyze/analyze.component').then(m => m.AnalyzeComponent)
    },
    // The signed-in user's tool runs (G3-840); lazy, as only signed-in users get there.
    {
        path: 'analyses',
        loadComponent: () =>
            import('./pages/analyses/analyses.component').then(m => m.AnalysesComponent)
    },
    // The basket of picked gene sets (G3-790); lazy, like the other secondary pages.
    {
        path: 'basket',
        loadComponent: () =>
            import('./pages/basket/basket.component').then(m => m.BasketComponent)
    },
    // Projects and groups (G3-797): the signed-in user's own records; lazy, like the basket.
    {
        path: 'projects',
        loadComponent: () =>
            import('./pages/projects/projects.component').then(m => m.ProjectsComponent)
    },
    {
        path: 'projects/:id',
        loadComponent: () =>
            import('./pages/projects/project.component').then(m => m.ProjectComponent)
    },
    {
        path: 'groups',
        loadComponent: () =>
            import('./pages/groups/groups.component').then(m => m.GroupsComponent)
    },
    {
        path: 'groups/:id',
        loadComponent: () =>
            import('./pages/groups/group.component').then(m => m.GroupComponent)
    },
    // A share link to an analysis (G3-845): `/shared#<token>`; it opens the run on Analyze.
    {
        path: 'shared',
        loadComponent: () =>
            import('./pages/shared-link/shared-link.component').then(m => m.SharedLinkComponent)
    },
    { path: '**', redirectTo: '' }  // Handles undefined routes
];
