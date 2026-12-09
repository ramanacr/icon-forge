import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideServiceWorker } from '@angular/service-worker';
import { trustedScriptUrl } from '@iconforge/trusted-worker';
import { App } from './app.js';
import { applyStoredTheme } from './theme.js';

applyStoredTheme();

void bootstrapApplication(App, {
  // WU-35: offline PWA. Register once the app is stable (or after 15 s) so first paint never waits on the worker.
  providers: [provideServiceWorker(trustedScriptUrl('ngsw-worker.js'), { enabled: !isDevMode(), registrationStrategy: 'registerWhenStable:15000' })],
});
