import type { CampaignView } from "../../sdk/return-vault";

interface QuoteData {
  view: Pick<CampaignView, "rates" | "status" | "vaultBalance">;
  limit: bigint;
  deviceActive: boolean;
}

export class AdmissionQuote {
  private sample: { data: QuoteData; startedAt: number } | null = null;
  private generation = 0;
  private refreshing = false;

  constructor(private readonly read: () => Promise<QuoteData>) {}

  get current(): QuoteData | null {
    return this.sample && performance.now() - this.sample.startedAt <= 10_000 ? this.sample.data : null;
  }

  invalidate(): void {
    this.sample = null;
    this.generation++;
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    const generation = this.generation;
    const startedAt = performance.now();
    try {
      const data = await this.read();
      if (generation === this.generation) this.sample = { data, startedAt };
    } catch {
      if (generation === this.generation) this.sample = null;
    } finally {
      this.refreshing = false;
      if (generation !== this.generation) void this.refresh();
    }
  }
}
