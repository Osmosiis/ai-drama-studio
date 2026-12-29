import "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { createOneSceneFixture } from "./one-scene.js";

async function main() {
  const { projectId } = await createOneSceneFixture();
  console.log(`Created one-scene project ${projectId}`);
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
