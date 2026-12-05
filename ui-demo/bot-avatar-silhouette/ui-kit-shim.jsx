// Demo-only stand-in for the dsh-ui-kit Button so the demo bundles the real avatar
// renderer without shipping the whole UI kit. The shipped plugin uses the real Button.
export function Button({ size, variant, className = '', children, ...rest }) {
  return <button type="button" className={`demo-btn ${className}`.trim()} data-size={size} data-variant={variant} {...rest}>{children}</button>
}
