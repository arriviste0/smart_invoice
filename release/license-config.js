/*
 * License service configuration.
 *
 * Before releasing an activation-protected build, replace SERVICE_URL with the
 * HTTPS Worker address printed by `npx wrangler deploy`, then set ENFORCED to true.
 * This file deliberately contains no password or billing information.
 */
window.VYAPAR_LICENSE_CONFIG = {
  SERVICE_URL: 'https://vyapar-sathi-activation.vyapar-sathi-activation.workers.dev',
  ENFORCED: true,
  APP_VERSION: '2.0.0'
};

