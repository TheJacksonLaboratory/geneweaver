import { Component, computed, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { RouterModule } from '@angular/router';
import { MessageModule } from 'primeng/message';
import { ToastModule } from 'primeng/toast';
import { environment } from "../environments/environment";
import { BasketService } from './services/basket.service';
import { SessionService } from './services/session.service';

@Component({
  imports: [RouterModule, MessageModule, ToastModule, AsyncPipe],
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {
  session = inject(SessionService);
  basket = inject(BasketService);
  readonly basketLabel = computed(() => {
    const count = this.basket.count();
    return `${count} gene set${count === 1 ? '' : 's'}`;
  });

  title = 'Geneweaver';
  version = environment.version;
}
