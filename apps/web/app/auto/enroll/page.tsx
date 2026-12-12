import "../../hub/hub.css";
import "./enroll.css";
import { EnrollmentApp } from "./enrollment-app";

export const dynamic = "force-dynamic";
export const metadata = { title: "Holocene · Approve an installation" };

export default function Page() {
  return <EnrollmentApp clientId={process.env.HOLOCENE_AUTO_GOOGLE_AUDIENCE ?? ""} />;
}
