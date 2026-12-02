import { IndustryLanding } from "@/features/landing/components/industry-page";
import { industryPage } from "@/features/landing/industries";
import { industryMetadata } from "@/features/landing/industry-metadata";
import { readPublicIndustryKits } from "@/features/landing/industries-public-server";

// VRT-02: the studio kit's marketing page (public, from the platform's published kit, else the code's copy)
export const metadata = industryMetadata("studio");

// ADM-06 (618) ב: the kit the platform published (cached an hour), else the code's copy
export const dynamic = "force-dynamic";

export default async function IndustryPage() {
  const published = await readPublicIndustryKits();
  return <IndustryLanding page={industryPage("studio", published?.["studio"])} />;
}
