import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(root, "web"),
  publicDir: false,
  plugins: [react()],
  // Rules shared with the server. Pages import /shared/<name>.js, whichever language the file is written in.
  resolve: { alias: [{ find: /^\/shared\/(.*)\.js$/, replacement: `${path.join(root, "shared")}/$1` }] },
  server: { fs: { allow: [root] } },
  build: { outDir: "dist", emptyOutDir: true },
});
