import React from "react";
import {
  Button,
  ConfirmModal,
  FilterBar,
  IconButton,
  IconCloseOutline16,
  InputField,
  SearchField,
  Tabs,
  createWorkbenchSidebarEntry,
} from "dsh-ui-kit";
import { resolveComposerCard, shouldOpenComposerMenuBelow } from "@omnimux/client-shared/composer-geometry";
import * as SkillShelf from "./skill-picker-logic.js";

const h = React.createElement;
const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React;

export {
  React,
  h,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  Button,
  ConfirmModal,
  FilterBar,
  IconButton,
  IconCloseOutline16,
  InputField,
  SearchField,
  Tabs,
  createWorkbenchSidebarEntry,
  SkillShelf,
  resolveComposerCard,
  shouldOpenComposerMenuBelow,
};
