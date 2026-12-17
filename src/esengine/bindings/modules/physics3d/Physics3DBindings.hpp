// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DBindings.hpp
 * @brief   The 3D physics module's extern "C" entry points, declared once for web and native.
 *
 * Getters tagged `@heapreturn` hand back module-owned memory that a native wrapper
 * copies, sized by the module's `*Bytes` helpers, never by a stride guessed on the far side.
 */
#pragma once

#include <cstddef>
#include <cstdint>

extern "C" {

// World lifecycle
void physics3d_init(float gx, float gy, float gz, uint32_t maxBodies);
void physics3d_shutdown();
int physics3d_isReady();
void physics3d_step(float dt, int collisionSteps);
void physics3d_optimize();
void physics3d_setLayerMask(uint32_t layer, uint32_t mask);
/// Every body on the line, nearest first, up to maxHits: writes (entity, entry, exit, px,py,pz, nx,ny,nz) each, entry
/// and exit as line fractions (exit 1 when the line ends inside), point and normal at entry. Returns the count. A shot
/// through thin cover needs the second body and how much of the first it crossed.
int physics3d_raycastAll(float ox, float oy, float oz, float dx, float dy, float dz, uint32_t layerMask, uint32_t maxHits);
/// Flag bit 0 also hits characters (a shot); plain physics3d_raycast ignores them, for line of sight and camera booms.
int physics3d_raycastWith(float ox, float oy, float oz, float dx, float dy, float dz,
                          uint32_t layerMask, uint32_t flags);
/// The project's solver settings. Each value <= 0 keeps the backend's own default
/// (Jolt's for Jolt, the usual ones for PhysX); allowSleep is 0 or 1. After init, before bodies.
void physics3d_setSolver(int velocityIterations, int positionIterations, int allowSleep,
                         float bounceThreshold);

// Bodies
uint32_t physics3d_addCompound(uint32_t entity, uintptr_t partsPtr, uint32_t count,
                               float px, float py, float pz, float qx, float qy, float qz, float qw,
                               int motion, float gravityScale, float linearDamping, float angularDamping,
                               int fixedRotation, uint32_t layer, int continuous,
                               float friction, float restitution, int isSensor, float mass);
uint32_t physics3d_addBox(uint32_t entity, float hx, float hy, float hz,
                          float px, float py, float pz,
                          float qx, float qy, float qz, float qw,
                          int motion, float gravityScale, float linearDamping,
                          float angularDamping, int fixedRotation, uint32_t layer,
                          int continuous, float friction, float restitution, int isSensor,
                          float cx, float cy, float cz);
uint32_t physics3d_addSphere(uint32_t entity, float radius,
                             float px, float py, float pz,
                             float qx, float qy, float qz, float qw,
                             int motion, float gravityScale, float linearDamping,
                             float angularDamping, int fixedRotation, uint32_t layer,
                             int continuous, float friction, float restitution, int isSensor,
                             float cx, float cy, float cz);
uint32_t physics3d_addCapsule(uint32_t entity, float radius, float halfHeight,
                              float px, float py, float pz,
                              float qx, float qy, float qz, float qw,
                              int motion, float gravityScale, float linearDamping,
                              float angularDamping, int fixedRotation, uint32_t layer,
                              int continuous, float friction, float restitution, int isSensor,
                              float cx, float cy, float cz);
uint32_t physics3d_addMeshBody(uint32_t entity, uintptr_t vertexPtr, uint32_t vertexCount,
                               uintptr_t indexPtr, uint32_t indexCount,
                               float px, float py, float pz,
                               float qx, float qy, float qz, float qw,
                               uint32_t layer, float friction, float restitution);
uint32_t physics3d_addConvexBody(uint32_t entity, uintptr_t vertexPtr, uint32_t vertexCount,
                                 float px, float py, float pz,
                                 float qx, float qy, float qz, float qw,
                                 int motion, float gravityScale, float linearDamping,
                                 float angularDamping, int fixedRotation, uint32_t layer,
                                 int continuous, float friction, float restitution, int isSensor);
void physics3d_removeBody(uint32_t bodyId);
void physics3d_setTransform(uint32_t bodyId, float px, float py, float pz,
                            float qx, float qy, float qz, float qw);
void physics3d_setLinearVelocity(uint32_t bodyId, float vx, float vy, float vz);
// Mass in kilograms, inertia scaled with it. Ignored for a non-moving body or a non-positive mass.
void physics3d_setMass(uint32_t bodyId, float mass);
// Impulse in newton seconds at a world point (the centre of mass when the point is NaN). Wakes the body; ignored for
// a non-moving body.
void physics3d_addImpulse(uint32_t bodyId, float ix, float iy, float iz, float px, float py, float pz);
// Newton metre seconds. Wakes the body.
void physics3d_addAngularImpulse(uint32_t bodyId, float ix, float iy, float iz);
// Radians per second about each world axis. Wakes the body.
void physics3d_setAngularVelocity(uint32_t bodyId, float wx, float wy, float wz);
// Metres per second squared. A sleeping body stays asleep until something wakes it.
void physics3d_setGravity(float gx, float gy, float gz);
// isAwake answers 0 for a sleeping or non-moving body.
void physics3d_setAwake(uint32_t bodyId, int awake);
int physics3d_isAwake(uint32_t bodyId);
// Writes (mass kg, world centre of mass m, inertia about each local axis kg m^2, infinite on a locked axis).
// Returns 0 for a non-moving body.
int physics3d_getBodyMassData(uint32_t bodyId);
int physics3d_getBodyState(uint32_t bodyId);
// Mass and angular state, what applying a force needs.
int physics3d_getBodyDynamics(uint32_t bodyId);
// Accumulated and applied over the next step; a force at a world point also turns the body.
void physics3d_addForce(uint32_t bodyId, float fx, float fy, float fz, float px, float py, float pz);
void physics3d_addTorque(uint32_t bodyId, float tx, float ty, float tz);

// Characters — swept rather than solved, and not bodies.
uint32_t physics3d_addCharacter(uint32_t entity, float radius, float halfHeight,
                                float px, float py, float pz, float maxSlope, float mass,
                                uint32_t layer, float pushForce);
void physics3d_removeCharacter(uint32_t characterId);
void physics3d_moveCharacter(uint32_t characterId, float vx, float vy, float vz,
                             float dt, float stepUp, float stepDown);
void physics3d_setCharacterPosition(uint32_t characterId, float px, float py, float pz);
void physics3d_setCharacterFrame(uint32_t characterId, float ux, float uy, float uz, float gx, float gy, float gz);

// Joints
uint32_t physics3d_addSwingTwistJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
    float px, float py, float pz, float ax, float ay, float az,
    float nx, float ny, float nz, float normalHalf, float planeHalf,
    float twistMin, float twistMax, int collideConnected);
uint32_t physics3d_addSixDOFJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
    float px, float py, float pz, float ax, float ay, float az, float nx, float ny, float nz,
    int translationMotion, int rotationMotion,
    float lx, float ly, float lz, float hx, float hy, float hz,
    float rx, float ry, float rz, float sx, float sy, float sz, int collideConnected);
void physics3d_setAdvancedJointMotor(uint32_t entity, int enable,
    float vx, float vy, float vz, float wx, float wy, float wz, float maxForce, float maxTorque);
uint32_t physics3d_addPointJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
                                 float px, float py, float pz, int collideConnected);
uint32_t physics3d_addHingeJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
                                 float px, float py, float pz,
                                 float ax, float ay, float az,
                                 int enableLimit, float lowerAngle, float upperAngle,
                                 int enableMotor, float motorSpeed, float maxTorque,
                                 int collideConnected);
uint32_t physics3d_addSliderJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
                                  float px, float py, float pz,
                                  float ax, float ay, float az,
                                  int enableLimit, float lower, float upper,
                                  int enableMotor, float motorSpeed, float maxForce,
                                  int collideConnected);
uint32_t physics3d_addDistanceJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
                                    float ax, float ay, float az,
                                    float bx, float by, float bz,
                                    float minLength, float maxLength,
                                    float frequency, float damping, int collideConnected);
uint32_t physics3d_addFixedJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB,
                                 int collideConnected);
void physics3d_removeJoint(uint32_t entity, uint32_t bodyA, uint32_t bodyB);
void physics3d_setJointMotor(uint32_t entity, int enable, float speed);
// Writes the last step's constraint (force N, torque N m), limits included, motor excluded. 1 for a joint, 0 for none.
int physics3d_jointForce(uint32_t entity);
// Hinge radians or slider metres, measured from the creation pose; a range that excludes 0 is widened to include it.
void physics3d_setJointLimits(uint32_t entity, int enable, float lower, float upper);
// Newton metres for a hinge, newtons for a slider.
void physics3d_setJointMotorLimit(uint32_t entity, float limit);
// Lengths in metres; frequency 0 is rigid.
void physics3d_setDistanceJoint(uint32_t entity, float minLength, float maxLength, float frequency, float damping);
float physics3d_jointValue(uint32_t entity);

// Queries. Each answers a hit count and leaves the hits in the query buffer.
int physics3d_raycast(float ox, float oy, float oz, float dx, float dy, float dz,
                      uint32_t layerMask);
// The first hit of a rotated box swept along (dx, dy, dz), written as sphereCast writes it.
int physics3d_boxCast(float px, float py, float pz, float hx, float hy, float hz,
                      float qx, float qy, float qz, float qw, float dx, float dy, float dz, uint32_t layerMask);
// The capsule's length runs along its local y, as a character stands.
int physics3d_capsuleCast(float px, float py, float pz, float radius, float halfHeight,
                          float qx, float qy, float qz, float qw, float dx, float dy, float dz, uint32_t layerMask);
int physics3d_sphereCast(float px, float py, float pz, float radius,
                         float dx, float dy, float dz, uint32_t layerMask);
int physics3d_overlapSphere(float px, float py, float pz, float radius, uint32_t layerMask);
int physics3d_overlapBox(float px, float py, float pz, float hx, float hy, float hz,
                         uint32_t layerMask);
int physics3d_overlapTurnedBox(float px, float py, float pz, float hx, float hy, float hz,
                               float qx, float qy, float qz, float qw, uint32_t layerMask);

// Readback: pointers cross as integers, sized by the matching `*Bytes()`.

// @heapreturn physics3d_transformsBytes()
uintptr_t physics3d_transforms();
size_t physics3d_transformsBytes();
// @heapreturn physics3d_contactEntersBytes()
uintptr_t physics3d_contactEnters();
size_t physics3d_contactEntersBytes();
// Closing speed along the normal, world units per second, one float per physics3d_contactEnters entry.
// @heapreturn physics3d_contactEnterSpeedsBytes()
uintptr_t physics3d_contactEnterSpeeds();
size_t physics3d_contactEnterSpeedsBytes();
// Effective mass 1 / (1/a + 1/b) in kg, a non-moving body having zero inverse mass; infinite when neither is dynamic.
// One float per physics3d_contactEnters entry.
// @heapreturn physics3d_contactEnterMassesBytes()
uintptr_t physics3d_contactEnterMasses();
size_t physics3d_contactEnterMassesBytes();
// Characters' hits this step, once per meeting until they part: (character, other, px,py,pz, nx,ny,nz toward the
// character, closing speed, effective mass kg). Read after the step; the next step's first move clears it.
// @heapreturn physics3d_characterHitsBytes()
uintptr_t physics3d_characterHits();
size_t physics3d_characterHitsBytes();
// @heapreturn physics3d_contactExitsBytes()
uintptr_t physics3d_contactExits();
size_t physics3d_contactExitsBytes();
// @heapreturn physics3d_sensorEntersBytes()
uintptr_t physics3d_sensorEnters();
size_t physics3d_sensorEntersBytes();
// @heapreturn physics3d_sensorExitsBytes()
uintptr_t physics3d_sensorExits();
size_t physics3d_sensorExitsBytes();
// @heapreturn physics3d_queryResultBytes()
uintptr_t physics3d_queryResult();
size_t physics3d_queryResultBytes();

}  // extern "C"
