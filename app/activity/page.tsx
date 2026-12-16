import type { Metadata } from "next";
import { ActivityPage } from "../../components/activity/activity-page.tsx";

export const metadata: Metadata = { title: "Activity and health · Swap Lab" };

export default function Page() {
  return <ActivityPage />;
}
