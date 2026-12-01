import type { NextConfig } from "next";

const config: NextConfig = {
  // Native/binary packages used only on the server.
  serverExternalPackages: ["@resvg/resvg-js", "postgres"],
};

export default config;
