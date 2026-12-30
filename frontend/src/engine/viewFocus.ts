/**
 * What a model asked to see, for panels that keep their own selection [0.31.0]: MOVE LIBRARY (its tab, collection and
 * entry) and ROUTING (one row, flashed and scrolled into view). Set by `show` and FOLLOW THE MODEL (mcpView), read by the
 * panels. A view change only: nothing is edited, nothing is saved. Each request is a new object, so asking for the same
 * thing twice shows it twice.
 */
import { create } from 'zustand';
import type { UnrealRow } from './unrealProtocol';

export type LibraryTab = 'moves' | 'snapshots' | 'templates';
export type LibraryCollection = 'project' | 'device' | 'builtin';
export interface LibraryFocus { tab: LibraryTab; collection: LibraryCollection; id?: string }
export interface RouteFocus { id: string }
/** USER GUIDE: a section anchor ('' = the top) [0.33.2] */
export interface GuideFocus { anchor: string }
/** UNREAL BRIDGE: one of its rows, scrolled into view and flashed [0.41.0] */
export interface UnrealFocus { row: UnrealRow }
/** BLENDER BRIDGE: the same [0.72.0] */
export type BlenderFocus = UnrealFocus;

export const useViewFocus = create<{ library: LibraryFocus | null; route: RouteFocus | null; guide: GuideFocus | null; unreal: UnrealFocus | null; blender: BlenderFocus | null }>(() => ({ library: null, route: null, guide: null, unreal: null, blender: null }));

export function focusLibrary(f: LibraryFocus): void { useViewFocus.setState({ library: { ...f } }); }
export function focusRoute(id: string): void { useViewFocus.setState({ route: { id } }); }
export function focusGuide(anchor: string): void { useViewFocus.setState({ guide: { anchor } }); }
export function focusUnrealRow(row: UnrealRow): void { useViewFocus.setState({ unreal: { row } }); }
export function focusBlenderRow(row: UnrealRow): void { useViewFocus.setState({ blender: { row } }); }
