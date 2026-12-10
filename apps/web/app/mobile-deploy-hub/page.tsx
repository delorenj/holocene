import "../hub/hub.css";
import "./deploy-hub.css";
import { DeployHubApp } from "./deploy-hub-app";
export const metadata = { title: "Holocene · Deploy hub" };
export default function Page() {
  return <DeployHubApp />;
}
