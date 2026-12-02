const DEFAULT_PIPELINE_STAGES = [
  { name: 'New', color: '#3b82f6' },
  { name: 'Contacted', color: '#f59e0b' },
  { name: 'Qualified', color: '#8b5cf6' },
  { name: 'Proposal', color: '#a855f7' },
  { name: 'Negotiation', color: '#ec4899' },
  { name: 'Won', color: '#10b981' },
  { name: 'Lost', color: '#ef4444' },
];

async function provisionDefaultPipeline(prisma, tenantId) {
  return prisma.$transaction(async (tx) => {
    let pipeline = await tx.pipeline.findFirst({
      where: { tenantId, isDefault: true },
      orderBy: { id: 'asc' },
    });
    if (!pipeline) {
      pipeline = await tx.pipeline.create({
        data: {
          name: 'Default Pipeline',
          description: 'Default sales pipeline',
          isDefault: true,
          tenantId,
        },
      });
    }

    const assignmentCount = await tx.pipelineStageAssignment.count({ where: { tenantId, pipelineId: pipeline.id } });
    for (const [position, definition] of DEFAULT_PIPELINE_STAGES.entries()) {
      let stage = await tx.pipelineStage.findFirst({ where: { tenantId, name: definition.name } });
      if (!stage) {
        stage = await tx.pipelineStage.create({ data: { ...definition, position: assignmentCount + position, tenantId } });
      }
      const assignment = await tx.pipelineStageAssignment.findUnique({
        where: { pipelineId_stageId: { pipelineId: pipeline.id, stageId: stage.id } },
      });
      if (!assignment) {
        await tx.pipelineStageAssignment.create({
          data: { pipelineId: pipeline.id, stageId: stage.id, tenantId, position },
        });
      } else {
        await tx.pipelineStageAssignment.update({
          where: { pipelineId_stageId: { pipelineId: pipeline.id, stageId: stage.id } },
          data: { position },
        });
      }
    }
    return pipeline;
  });
}

module.exports = { DEFAULT_PIPELINE_STAGES, provisionDefaultPipeline };
