import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { start } from "./state.ts";
import "./styles.css";

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
void start();
