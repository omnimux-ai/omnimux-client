# Replace captured tablet artwork with a drawn preview

Remove the retired desktop preview from the tracked files. Use static shapes and existing theme tokens for the tablet shown on the remote-control setup page. Keep the phone image, copy and setup controls. The figure remains decorative, with no content announced to assistive technology.

The design follows the existing portable device layout and app theme. The interactive preview was exercised in light, dark and a 390-pixel viewport before updating the product.

## 回归验证

### Current artwork does not depend on retired images

- 输入范围：桌面引导页面、其静态资源和仓库中的旧展示图。
- 性质：平板使用无文字的主题图形，静态台账不再包含两张旧图。原使用入口、手机素材和设置交互保留。
- 属性用例：`app/dsh-desktop-next/tests/onboarding-artwork.spec.ts`
- 撤回后失败：在基线内容上运行新增断言，平板仍由图片元素导入，且两张旧图存在。
- 恢复后通过：恢复清理后新增断言和现有引导单测通过。独立运行真实构建的引导页，验收平板图形、亮暗主题、窄屏和前后导航。
