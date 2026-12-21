/**
 * PrintStock Stock Take Configuration
 *
 * Host THIS repo publicly on GitHub Pages (contains only the blank UI — zero stock data).
 * Connects to your existing PRIVATE GitHub repository (printstock-inventory) using either:
 *   - Read-Only Token (to scan & export CSV stock-take reports), OR
 *   - Read & Write Token (to also commit counted quantities straight back to inventory.json).
 */
window.STOCKTAKE_CONFIG = {
  privateRepoMode: true,
  githubOwner: "",
  githubRepo: "printstock-inventory",
  githubBranch: "main",
  inventoryPath: "inventory.json",
  actualOutputPath: "inventoryactual.json",
  defaultCurrency: "GBP",

  // Cooldown (ms) before the SAME barcode can be counted again automatically
  sameBarcodeCooldownMs: 1800,

  // Cooldown (ms) before a DIFFERENT barcode can be counted (enables rapid scanning)
  differentBarcodeCooldownMs: 450
};
