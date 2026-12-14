// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderCanonicalStages.hpp
 * @brief   The engine-owned vertex stages and the record and morph snippets they share.
 */
#pragma once

#include <string>

namespace esengine::resource {

bool namesRecords(const std::string& stageText);
std::string instanceRecordWGSL();
std::string instanceRecordGLSLDecls();
std::string instanceRecordGLSLBodies();
std::string morphHelpersGLSL();
std::string morphHelpersWGSL();
void fillHook(std::string& src, const std::string& token, const std::string& text);
std::string wgslCanonicalVSOut(bool lit);
std::string canonicalVertexStageWGSL(bool lit, const std::string& hook = {}, const std::string& outline = {});
std::string wgslPPVSOut();
std::string canonicalPPVertexStageWGSL();
std::string canonicalPPVertexStage();
std::string canonicalVertexStage(bool lit, const std::string& hook = {}, const std::string& outline = {});

}  // namespace esengine::resource
